/**
 * 通用可读章节页适配器（规格 §6.1 / §6.2）：Readability + Turndown（与 runtime `web_fetch` 同款依赖链），
 * 同域「下一章」翻页（默认 1 章，上限 5 章）。适用于 SSR 小说章节页 / 长文 / 公众号文章等可读页面。
 */
import { JSDOM } from 'jsdom'
import { Readability } from '@mozilla/readability'
import TurndownService from 'turndown'
import { fetchText, BROWSER_UA } from '../web-content-io'
import { WebContentError, WEB_CONTENT_LIMITS } from '../web-content.types'
import type { AdapterRunContext, AdapterOutcome, WebContentAdapter } from './types'

const turndown = new TurndownService({ headingStyle: 'atx', codeBlockStyle: 'fenced' })

const MIN_ARTICLE_CHARS = 200
const NEXT_LINK_RE = /^(下一章|下一节|下一页|下一回|next(\s*chapter|\s*page)?)$/i

export interface ExtractedArticle {
  title: string
  markdown: string
  nextUrl: string | null
}

function findNextChapterUrl(doc: Document, baseUrl: URL): string | null {
  const anchors = Array.from(doc.querySelectorAll('a[href]'))
  for (const a of anchors) {
    const text = (a.textContent ?? '').replace(/\s+/g, '').trim()
    if (!NEXT_LINK_RE.test(text)) continue
    const href = a.getAttribute('href')
    if (!href) continue
    try {
      const next = new URL(href, baseUrl)
      if (next.protocol !== 'https:' && next.protocol !== 'http:') continue
      if (next.hostname.toLowerCase() !== baseUrl.hostname.toLowerCase()) continue
      if (next.toString() === baseUrl.toString()) continue
      return next.toString()
    } catch {
      /* 忽略非法 href */
    }
  }
  return null
}

/** 纯函数：HTML → 正文 Markdown + 标题 + 同域下一章链接。 */
export function extractReadableArticle(html: string, pageUrl: string): ExtractedArticle | null {
  const dom = new JSDOM(html, { url: pageUrl })
  const doc = dom.window.document
  const titleFromDom = (doc.title ?? '').trim()
  const article = new Readability(doc).parse()
  const contentHtml = article?.content ?? ''
  const markdown = contentHtml ? turndown.turndown(contentHtml).trim() : ''
  if (!markdown) return null
  let base: URL
  try {
    base = new URL(pageUrl)
  } catch {
    return null
  }
  const nextUrl = findNextChapterUrl(doc, base)
  const title = (article?.title ?? titleFromDom).trim() || base.pathname
  return { title, markdown, nextUrl }
}

function stripTitle(markdown: string, title: string): string {
  // Readability 会在正文开头重复标题（`# xxx`）；拼装时已单列标题，剥掉避免重复
  const firstLine = markdown.split('\n', 1)[0]?.trim() ?? ''
  if (firstLine.replace(/^#+\s*/, '').trim() === title.trim()) {
    return markdown.slice(firstLine.length).replace(/^\n+/, '')
  }
  return markdown
}

export class HtmlChapterAdapter implements WebContentAdapter {
  async run(ctx: AdapterRunContext): Promise<AdapterOutcome> {
    if (ctx.kind === 'video' || ctx.kind === 'audio' || ctx.kind === 'image') {
      throw new WebContentError(
        'unsupported_site',
        `该链接是网页，按 kind=${ctx.kind} 抽取媒体请改 kind=auto 或直接给媒体直链。`,
      )
    }
    const fetchOpt = ctx.fetchImpl ? { fetchImpl: ctx.fetchImpl } : {}
    const maxChapters = Math.min(Math.max(ctx.chapters, 1), WEB_CONTENT_LIMITS.chaptersMax)
    const first = await fetchText(ctx.url, {
      headers: { 'user-agent': BROWSER_UA, accept: 'text/html,text/plain' },
      maxBytes: WEB_CONTENT_LIMITS.htmlMaxBytes,
      ...fetchOpt,
    })
    const ctype = first.contentType.toLowerCase()
    if (ctype && !/text\/html|text\/plain|application\/xhtml/.test(ctype)) {
      throw new WebContentError(
        'unsupported_site',
        `该链接返回 ${ctype.split(';')[0]}，不是可读网页（若为媒体直链请让服务按直链处理）`,
      )
    }
    const sections: Array<{ title: string; markdown: string }> = []
    let firstTitle = ''
    let pageUrl = ctx.url
    let page = first
    for (let i = 0; i < maxChapters; i++) {
      const extracted = extractReadableArticle(page.text, page.finalUrl || pageUrl)
      if (!extracted) {
        if (i === 0) {
          throw new WebContentError(
            'empty_content',
            '未从页面抽取到可读正文（可能是反爬页、纯图页或非文章页）',
            '请换章节页直链或让用户直接粘贴正文。',
          )
        }
        break
      }
      const body = stripTitle(extracted.markdown, extracted.title)
      if (i === 0) firstTitle = extracted.title
      if (body.replace(/\s/g, '').length < MIN_ARTICLE_CHARS) {
        if (i === 0) {
          throw new WebContentError(
            'empty_content',
            `页面正文过短（${body.replace(/\s/g, '').length} 字符 < ${MIN_ARTICLE_CHARS}），判定为不可读/付费页`,
          )
        }
        break
      }
      if (i === 0 && ctx.dryRun) {
        return {
          probe: true,
          kind: 'text',
          title: ctx.title?.trim() || extracted.title,
          platform: 'web',
          sourceUrl: ctx.url,
          chapterCount: 1,
          note: '通用网页章节：dry_run 只解析标题与正文可读性，不转存资产；置 dry_run=false 后实际抓取并转存。',
        }
      }
      sections.push({ title: extracted.title, markdown: body })
      if (!extracted.nextUrl) break
      pageUrl = extracted.nextUrl
      try {
        page = await fetchText(pageUrl, {
          headers: { 'user-agent': BROWSER_UA, accept: 'text/html,text/plain' },
          maxBytes: WEB_CONTENT_LIMITS.htmlMaxBytes,
          ...fetchOpt,
        })
      } catch {
        break // 下一章不可达不失败，保留已抓章节
      }
      if (sections.length >= maxChapters) break
    }
    const title = ctx.title?.trim() || firstTitle
    const fetchedAt = new Date(ctx.now()).toISOString()
    const parts: string[] = [
      `# ${title}`,
      '',
      `- 来源：${ctx.url}`,
      `- 抓取时间：${fetchedAt}`,
      `- 章节数：${sections.length}`,
      '',
    ]
    if (sections.length === 1) {
      parts.push(sections[0]!.markdown, '')
    } else {
      for (const s of sections) {
        parts.push(`## ${s.title}`, '', s.markdown, '')
      }
    }
    const markdown = parts.join('\n')
    if (Buffer.byteLength(markdown, 'utf8') > WEB_CONTENT_LIMITS.textMaxBytes) {
      throw new WebContentError(
        'too_large',
        `文本超过上限 ${WEB_CONTENT_LIMITS.textMaxBytes / (1024 * 1024)}MB`,
        '请减少 chapters 或抓取更短的页面。',
      )
    }
    return {
      probe: false,
      kind: 'text',
      title,
      platform: 'web',
      sourceUrl: ctx.url,
      markdown,
      chapterCount: sections.length,
    }
  }
}
