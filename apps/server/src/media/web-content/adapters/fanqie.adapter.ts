/**
 * 番茄小说适配器（规格 §6.1 / §6.3，M0 实测裁剪后的承诺面）。
 *
 * M0 实测（2026-12-31）：
 * - 书页 SSR（`window.__INITIAL_STATE__.page`）可直接拿到 书名 / 作者 / 简介 / 字数
 *   / `chapterListWithVolume`（含 `isChapterLock` / `needPay` / `isPaidPublication` / `isPaidStory` 锁章字段）；
 * - 公开阅读页正文 **PUA 字体混淆**（实测首章 934/1686 字符为私用区码点，55%）⇒ 正文不可直接读；
 *   ⇒ 按规格 §6.3 U-1 回退口径：**首期只做书信息 + 公开目录**（dry_run 可看锁章标记），
 *   正文一律 fail-closed（`empty_content`），不做字体映射逆向、不调任何返回锁章全文的通道。
 */
import { JSDOM } from 'jsdom'
import { fetchText, BROWSER_UA } from '../web-content-io'
import { WebContentError, WEB_CONTENT_LIMITS } from '../web-content.types'
import type { AdapterRunContext, AdapterOutcome, WebContentAdapter } from './types'

export interface FanqieChapterItem {
  itemId: string
  title: string
  index: number
  locked: boolean
  firstPassTime?: number
}

export interface FanqieBookState {
  bookName: string
  author: string
  abstract: string
  wordNumber?: number
  chapterTotal: number
  chapters: FanqieChapterItem[]
}

interface RawChapter {
  itemId?: string | number
  title?: string
  realChapterOrder?: string | number
  needPay?: number
  isChapterLock?: boolean
  isPaidPublication?: boolean
  isPaidStory?: boolean
  firstPassTime?: string | number
}

interface RawBookPage {
  bookName?: string
  author?: string
  authorName?: string
  abstract?: string
  wordNumber?: number
  chapterTotal?: number
  chapterListWithVolume?: RawChapter[][]
}

/** 从 HTML 里取出 `window.__INITIAL_STATE__ = {…}` 的 JSON 对象（marker 之后做花括号配对）。 */
export function extractAssignedJson(html: string, marker: string): unknown | null {
  const at = html.indexOf(marker)
  if (at < 0) return null
  const start = html.indexOf('{', at + marker.length)
  if (start < 0) return null
  let depth = 0
  let inString = false
  let escaped = false
  for (let i = start; i < html.length; i++) {
    const ch = html[i]!
    if (inString) {
      if (escaped) escaped = false
      else if (ch === '\\') escaped = true
      else if (ch === '"') inString = false
      continue
    }
    if (ch === '"') inString = true
    else if (ch === '{') depth++
    else if (ch === '}') {
      depth--
      if (depth === 0) {
        const raw = html.slice(start, i + 1)
        try {
          return JSON.parse(raw)
        } catch {
          return null
        }
      }
    }
  }
  return null
}

export function isFanqieChapterLocked(item: RawChapter): boolean {
  return (
    item.isChapterLock === true ||
    item.isPaidPublication === true ||
    item.isPaidStory === true ||
    (typeof item.needPay === 'number' && item.needPay > 0)
  )
}

/** 纯函数：从书页 HTML 解析书籍信息与公开目录（锁章字段 fail-closed：任一标志为真即 locked）。 */
export function parseFanqieBookState(html: string): FanqieBookState | null {
  const state = extractAssignedJson(html, 'window.__INITIAL_STATE__') as
    | { page?: RawBookPage }
    | null
  const page = state?.page
  if (!page || typeof page.bookName !== 'string' || !page.bookName.trim()) return null
  const flat: RawChapter[] = []
  for (const volume of page.chapterListWithVolume ?? []) {
    if (!Array.isArray(volume)) continue
    for (const ch of volume) flat.push(ch)
  }
  const chapters: FanqieChapterItem[] = flat
    .filter((ch) => typeof ch.title === 'string' && ch.title.trim())
    .map((ch, idx) => {
      const order = Number(ch.realChapterOrder)
      const passTs = Number(ch.firstPassTime)
      return {
        itemId: String(ch.itemId ?? ''),
        title: (ch.title as string).trim(),
        index: Number.isFinite(order) && order > 0 ? Math.floor(order) : idx + 1,
        locked: isFanqieChapterLocked(ch),
        ...(Number.isFinite(passTs) && passTs > 0 ? { firstPassTime: passTs } : {}),
      }
    })
    .sort((a, b) => a.index - b.index || a.title.localeCompare(b.title))
  const total =
    typeof page.chapterTotal === 'number' && page.chapterTotal > 0
      ? Math.floor(page.chapterTotal)
      : chapters.length
  return {
    bookName: page.bookName.trim(),
    author: (page.authorName ?? page.author ?? '').trim(),
    abstract: (page.abstract ?? '').trim(),
    ...(typeof page.wordNumber === 'number' && page.wordNumber > 0
      ? { wordNumber: Math.floor(page.wordNumber) }
      : {}),
    chapterTotal: total,
    chapters,
  }
}

/** 统计正文里的 PUA（私用区）字符占比：字体混淆页面的 fail-closed 判据。 */
export function puaRatio(text: string): number {
  const compact = text.replace(/\s+/g, '')
  if (!compact) return 0
  let pua = 0
  for (const ch of compact) {
    const cp = ch.codePointAt(0) ?? 0
    if ((cp >= 0xe000 && cp <= 0xf8ff) || (cp >= 0xf0000 && cp <= 0xffffd)) pua++
  }
  return pua / compact.length
}

/** PUA 占比阈值：超过 2% 判为字体混淆（实测番茄 55%）。 */
export const FANQIE_PUA_THRESHOLD = 0.02
/** 正文字数下限：短于此判为锁章/试读（规格 §6.3 U-2 fail-closed）。 */
export const FANQIE_MIN_CHAPTER_CHARS = 300

export interface FanqieChapterContent {
  title: string
  text: string
  puaRatio: number
  locked: boolean
}

/** 纯函数：解析公开阅读页（`.muye-reader-content`）正文。 */
export function parseFanqieReaderPage(html: string): FanqieChapterContent {
  const dom = new JSDOM(html)
  const doc = dom.window.document
  const bodyEl = doc.querySelector('.muye-reader-content')
  const text = (bodyEl?.textContent ?? '').replace(/\r/g, '').trim()
  const rawTitle = (doc.querySelector('h1')?.textContent ?? doc.title ?? '').trim()
  const title = rawTitle.split(/[_|]/)[0]?.trim() || '番茄章节'
  const ratio = puaRatio(text)
  const locked = ratio > FANQIE_PUA_THRESHOLD || text.replace(/\s/g, '').length < FANQIE_MIN_CHAPTER_CHARS
  return { title, text, puaRatio: ratio, locked }
}

export function parseFanqieUrl(url: string): { kind: 'book' | 'reader'; id: string } | null {
  const book = /\/page\/(\d+)/.exec(url)
  if (book) return { kind: 'book', id: book[1]! }
  const reader = /\/reader\/(\d+)/.exec(url)
  if (reader) return { kind: 'reader', id: reader[1]! }
  return null
}

export class FanqieAdapter implements WebContentAdapter {
  async run(ctx: AdapterRunContext): Promise<AdapterOutcome> {
    if (ctx.kind === 'video' || ctx.kind === 'audio' || ctx.kind === 'image') {
      throw new WebContentError('unsupported_site', '番茄书页产出的是文本，请改 kind=text 或 auto。')
    }
    const target = parseFanqieUrl(ctx.url)
    if (!target) {
      throw new WebContentError(
        'unsupported_site',
        '仅支持番茄书页（/page/<id>）与阅读页（/reader/<id>）链接；分享口令里抽不出 URL 时不支持。',
      )
    }
    const fetchOpt = ctx.fetchImpl ? { fetchImpl: ctx.fetchImpl } : {}
    const fetched = await fetchText(ctx.url, {
      headers: { 'user-agent': BROWSER_UA, referer: 'https://fanqienovel.com/' },
      maxBytes: WEB_CONTENT_LIMITS.htmlMaxBytes,
      ...fetchOpt,
    })
    if (target.kind === 'book') {
      return this.runBook(ctx, fetched.text)
    }
    return this.runReader(ctx, fetched.text)
  }

  private runBook(ctx: AdapterRunContext, html: string): AdapterOutcome {
    const book = parseFanqieBookState(html)
    if (!book) {
      throw new WebContentError(
        'empty_content',
        '未在书页解析到书籍信息（页面结构可能已变化或命中反爬页）',
      )
    }
    const title = ctx.title?.trim() || book.bookName
    if (ctx.dryRun) {
      const preview = book.chapters.slice(0, 50)
      return {
        probe: true,
        kind: 'text',
        title,
        platform: 'fanqie',
        chapters: preview.map((c) => ({ index: c.index, title: c.title, locked: c.locked })),
        chapterCount: book.chapterTotal,
        note:
          '番茄正文受字体混淆保护：本版仅支持书籍信息与公开目录探测，正文抓取暂不支持（不会绕过付费/锁章）。' +
          (book.chapters.length > preview.length ? `目录仅展示前 ${preview.length} 章。` : ''),
      }
    }
    const catalogLines: string[] = []
    const maxCatalog = 500
    for (const ch of book.chapters.slice(0, maxCatalog)) {
      catalogLines.push(`${ch.index}. ${ch.title}${ch.locked ? '（锁章/付费）' : ''}`)
    }
    if (book.chapters.length > maxCatalog) {
      catalogLines.push(`… 其余 ${book.chapters.length - maxCatalog} 章见原页面目录`)
    }
    const fetchedAt = new Date(ctx.now()).toISOString()
    const markdown = [
      `# ${book.bookName}`,
      '',
      `- 作者：${book.author || '未知'}`,
      `- 来源：${ctx.url}`,
      `- 抓取时间：${fetchedAt}`,
      ...(book.wordNumber ? [`- 字数：${book.wordNumber}`] : []),
      `- 目录章节数：${book.chapterTotal}${book.chapters.length ? `（已解析 ${book.chapters.length} 章）` : ''}`,
      '',
      '> 说明：番茄正文受字体混淆保护，本版仅抓取书籍信息与公开目录（不含正文）。',
      '',
      ...(book.abstract ? ['## 简介', '', book.abstract, ''] : []),
      '## 目录',
      '',
      ...catalogLines,
      '',
    ].join('\n')
    return {
      probe: false,
      kind: 'text',
      title,
      platform: 'fanqie',
      sourceUrl: ctx.url,
      markdown,
      ...(book.author ? { author: book.author } : {}),
      chapterCount: 0,
      catalogCount: book.chapters.length,
      note: '仅抓取到书籍信息与公开目录：番茄正文受字体混淆保护，本版不支持抽取正文。',
    }
  }

  private runReader(ctx: AdapterRunContext, html: string): AdapterOutcome {
    const chapter = parseFanqieReaderPage(html)
    const title = ctx.title?.trim() || chapter.title
    const obfuscated = chapter.puaRatio > FANQIE_PUA_THRESHOLD
    if (ctx.dryRun) {
      return {
        probe: true,
        kind: 'text',
        title,
        platform: 'fanqie',
        ...(chapter.locked && !obfuscated ? { paywalled: true as const } : {}),
        note: obfuscated
          ? `该章正文含 ${(chapter.puaRatio * 100).toFixed(0)}% 字体混淆字符（PUA），本版不支持还原；请改用书页链接获取目录信息。`
          : chapter.text.length < FANQIE_MIN_CHAPTER_CHARS
            ? '正文过短，疑似锁章/试读，本版只抓公开免费章。'
            : '公开章节，正文可直接抽取。',
      }
    }
    if (obfuscated) {
      throw new WebContentError(
        'empty_content',
        `番茄章节正文受字体混淆保护（PUA 占比 ${(chapter.puaRatio * 100).toFixed(0)}%），本版不抽取正文`,
        '可改用番茄书页 URL 获取书籍信息与公开目录（dry_run 可看锁章标记）；正文需用户自行提供可读来源。',
      )
    }
    if (chapter.text.replace(/\s/g, '').length < FANQIE_MIN_CHAPTER_CHARS) {
      throw new WebContentError('paid_chapter', '该章节正文过短，判定为锁章/试读（fail-closed）')
    }
    const fetchedAt = new Date(ctx.now()).toISOString()
    const markdown = [`# ${title}`, '', `- 来源：${ctx.url}`, `- 抓取时间：${fetchedAt}`, '', chapter.text, ''].join('\n')
    return {
      probe: false,
      kind: 'text',
      title,
      platform: 'fanqie',
      sourceUrl: ctx.url,
      markdown,
      chapterCount: 1,
    }
  }
}
