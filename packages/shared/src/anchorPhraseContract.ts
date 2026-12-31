/**
 * anchor phrase「整串逐字复制」契约（B-0 收口刀 · spec 2026-12-08-bible-knife-anchor-and-refslot-design.md §2 刀 1）。
 *
 * 为什么要有这个纯函数：
 *  - 上一刀把「anchor phrase 从基准卡逐字复制」写成了 skill 里的**自然语言软判据**，
 *    没有可执行的判定口径 ⇒ 生产实测出现两种漂移：整串被截断成前缀、标点被改写。
 *  - 软判据不可执行 ⇒ 无法在 QC 里机械复核，也无法在将来升格为平台门禁。
 *
 * 边界（第一原则）：
 *  - **纯函数、零 IO、零 DB**：只回答「这段 anchor 串是不是原样出现在每个 beat 里」，
 *    不做画质评分、不做语义判断、不改任何数据结构。
 *  - 不新建平台能力：既有 `drama-storyboard` 基准卡是唯一来源，本模块只读文本。
 */

import type { RefMediaType } from './nodeRefs'

/** 基准卡里声明 anchor phrase 的行标记（大小写不敏感；允许「anchor phrase」「anchor」「锚定短语」）。 */
const ANCHOR_LINE = /(anchor\s*(?:phrase)?|锚定短语|锚点短语)\s*[:：=]?\s*(.*)$/i

/** 成对引号：「」/“”/『』/""/'' —— 基准卡里 anchor 串通常带引号。 */
const QUOTED = /[「『“"']([^「』“”"']{4,})[」』”"']/

/** 时间分段标记：`[0-4s]` 或 `0–4s：`（半角/全角连字符都认；2026-12-31 起支持小数秒如 `2.5s-4.5s`）。单一真源，供 beat 覆盖与分镜表契约共用。 */
export const TIME_SEGMENT_MARKER = /\[?\s*(\d+(?:\.\d+)?)\s*[-–~]\s*(\d+(?:\.\d+)?)\s*s\s*\]?[:：]?/g
const BEAT_MARKER = TIME_SEGMENT_MARKER

export interface AnchorSegment {
  start: number
  end: number
}

export interface AnchorPhraseCheck {
  /** 从基准卡抽出的 anchor 整串。 */
  phrase: string
  /** 整串是否原样出现在 prompt 全文（连续子串，无截断/无标点改写）。 */
  verbatim: boolean
  /** 逐 beat 的整串命中情况，顺序与输入 segments 一致。 */
  perBeat: boolean[]
  /** 命中该整串的 beat 数。 */
  coveredBeats: number
  /** beat 总数（无分段时为 0）。 */
  totalBeats: number
  /** 缺失整串的 beat 序号（0-based），供 QC 指名「缺哪个 beat」。 */
  missingBeats: number[]
}

export interface AnchorCoverageReport {
  /** 基准卡里抽到的 anchor 串（去重、保持出现顺序）。 */
  phrases: AnchorPhraseCheck[]
  /** 全部 anchor 串在全部 beat 里都整串出现 ⇒ true。 */
  ok: boolean
  /** 没抽到 anchor 串（卡里没写 / 写法不认）——QC 应判「缺基准卡」而不是「FAIL」。 */
  noAnchorInCard: boolean
}

/**
 * 从基准卡文本抽取 anchor phrase 整串。
 *
 * 口径：逐行找 anchor 标记行 → 取该行第一个成对引号内容；没有引号时取标记后整行
 * （去掉行尾标点）。找不到任何标记行时返回空数组（调用方据此判「卡里没写 anchor」，
 * 而不是判「逐字复制失败」——两者的处置动作不同）。
 */
export function extractAnchorPhrases(cardText: string): string[] {
  const out: string[] = []
  for (const raw of String(cardText ?? '').split(/\r?\n/)) {
    const line = raw.trim()
    if (!line) continue
    const m = ANCHOR_LINE.exec(line)
    if (!m) continue
    const tail = m[2] ?? ''
    const quoted = QUOTED.exec(tail)
    const phrase = (quoted ? quoted[1] : tail)
      .replace(/[。．.；;]+$/, '')
      .trim()
    if (phrase.length >= 4 && !out.includes(phrase)) out.push(phrase)
  }
  return out
}

/** 整串是否原样出现（连续子串；不做归一化，不容忍标点改写/截断/同义替换）。 */
export function isVerbatimAnchor(phrase: string, text: string): boolean {
  if (!phrase) return false
  return String(text ?? '').includes(phrase)
}

/**
 * 按时间分段标记把 prompt 切成 beat 片段。
 *
 * 返回的片段按出现顺序，start/end 为秒；无任何标记时返回空数组（表示「没有分段」，
 * 此时整串覆盖判据退化为「全文整串命中」，不按 beat 计）。
 */
export function splitPromptBeats(prompt: string): Array<AnchorSegment & { text: string }> {
  const text = String(prompt ?? '')
  const marks: Array<{ start: number; end: number; at: number; len: number }> = []
  BEAT_MARKER.lastIndex = 0
  let m: RegExpExecArray | null
  while ((m = BEAT_MARKER.exec(text)) !== null) {
    marks.push({ start: Number(m[1]), end: Number(m[2]), at: m.index, len: m[0].length })
  }
  if (marks.length === 0) return []
  return marks.map((mk, i) => {
    const from = mk.at
    const to = i + 1 < marks.length ? marks[i + 1].at : text.length
    return { start: mk.start, end: mk.end, text: text.slice(from, to) }
  })
}

/**
 * 核心判定：基准卡 anchor 串 → prompt 每个 beat 是否整串出现。
 *
 * @param cardText   基准卡文本（角色卡 / 场景卡）
 * @param prompt     视频节点 prompt
 * @param segments   可选：外部已知的时间分段（秒）；不给时从 prompt 的时间标记自动切
 */
export function checkAnchorPhraseCoverage(input: {
  cardText: string
  prompt: string
  segments?: AnchorSegment[]
}): AnchorCoverageReport {
  const phrases = extractAnchorPhrases(input.cardText)
  if (phrases.length === 0) {
    return { phrases: [], ok: false, noAnchorInCard: true }
  }
  const prompt = String(input.prompt ?? '')
  const beats =
    input.segments && input.segments.length > 0
      ? input.segments.map((s, i) => {
          const slice = splitPromptBeats(prompt)[i]
          return { start: s.start, end: s.end, text: slice ? slice.text : prompt }
        })
      : splitPromptBeats(prompt)

  const checks: AnchorPhraseCheck[] = phrases.map((phrase) => {
    const perBeat = beats.map((b) => isVerbatimAnchor(phrase, b.text))
    const coveredBeats = perBeat.filter(Boolean).length
    return {
      phrase,
      verbatim: isVerbatimAnchor(phrase, prompt),
      perBeat,
      coveredBeats,
      totalBeats: beats.length,
      missingBeats: perBeat.map((ok, i) => (ok ? -1 : i)).filter((i) => i >= 0),
    }
  })

  const ok =
    checks.length > 0 &&
    checks.every((c) => {
      if (!c.verbatim) return false
      if (c.totalBeats === 0) return true
      return c.coveredBeats === c.totalBeats
    })

  return { phrases: checks, ok, noAnchorInCard: false }
}

/** QC 报告用：把覆盖报告渲染成一行行可读结论（缺哪个 beat 指名）。 */
export function formatAnchorCoverageReport(report: AnchorCoverageReport): string[] {
  if (report.noAnchorInCard) return ['基准卡未声明 anchor phrase：先回上游补齐基准卡，再谈逐字复制。']
  return report.phrases.map((c) => {
    if (!c.verbatim) return `anchor「${c.phrase}」未整串出现在 prompt（可能被截断或改写标点）——必须原样复制。`
    if (c.totalBeats === 0) return `anchor「${c.phrase}」整串出现，但 prompt 没有时间分段，无法逐 beat 复核。`
    if (c.coveredBeats === c.totalBeats) return `anchor「${c.phrase}」逐 beat 整串命中（${c.coveredBeats}/${c.totalBeats}）。`
    const miss = c.missingBeats.map((i) => `第${i + 1}段`).join('、')
    return `anchor「${c.phrase}」缺 ${miss}（命中 ${c.coveredBeats}/${c.totalBeats}）——缺的 beat 必须补上同一整串。`
  })
}

/** 供未来门禁/工具层复用的媒体类型别名（避免各层各自维护前缀表）。 */
export const ANCHOR_MEDIA_TYPES: readonly RefMediaType[] = ['image', 'video', 'audio', 'text']
