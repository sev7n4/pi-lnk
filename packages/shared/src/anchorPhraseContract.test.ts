import { describe, it, expect } from 'vitest'
import {
  checkAnchorPhraseCoverage,
  extractAnchorPhrases,
  formatAnchorCoverageReport,
  isVerbatimAnchor,
  splitPromptBeats,
} from './anchorPhraseContract'

const CARD = [
  '## 角色基准卡·许晴',
  '- 定妆图 refKey：I1',
  '- anchor phrase「穿藏青色连衣裙、扎低马尾的女性，二十五六岁，深棕低马尾#4A3B2A」',
  '- 音色 profile_id：voice_xuqing',
].join('\n')

const PROMPT_OK = [
  '对象引用段：',
  '角色A(I1)=身份锚点，保留五官与服装、忽略表情',
  '',
  '分段时间线（一镜到底，12 秒）：',
  '0–4s：穿藏青色连衣裙、扎低马尾的女性，二十五六岁，深棕低马尾#4A3B2A，背对镜头静立。',
  '4–9s：穿藏青色连衣裙、扎低马尾的女性，二十五六岁，深棕低马尾#4A3B2A，缓缓转身。',
  '9–12s：穿藏青色连衣裙、扎低马尾的女性，二十五六岁，深棕低马尾#4A3B2A，正面定格。',
].join('\n')

describe('anchorPhraseContract', () => {
  it('extracts the anchor phrase from a baseline card', () => {
    expect(extractAnchorPhrases(CARD)).toEqual([
      '穿藏青色连衣裙、扎低马尾的女性，二十五六岁，深棕低马尾#4A3B2A',
    ])
  })

  it('extracts from a line without quotes', () => {
    expect(extractAnchorPhrases('anchor phrase: 穿红外套的短发女性')).toEqual(['穿红外套的短发女性'])
  })

  it('returns empty when the card declares no anchor phrase', () => {
    expect(extractAnchorPhrases('## 角色基准卡\n- 定妆图 refKey：I1')).toEqual([])
  })

  it('splits beats on both bracket and dash markers', () => {
    expect(splitPromptBeats('[0-4s] A\n[4-8s] B').map((b) => [b.start, b.end])).toEqual([
      [0, 4],
      [4, 8],
    ])
    expect(splitPromptBeats('0–4s：A\n4–8s：B').map((b) => [b.start, b.end])).toEqual([
      [0, 4],
      [4, 8],
    ])
  })

  it('reports full coverage when every beat repeats the whole anchor string', () => {
    const report = checkAnchorPhraseCoverage({ cardText: CARD, prompt: PROMPT_OK })
    expect(report.ok).toBe(true)
    expect(report.noAnchorInCard).toBe(false)
    expect(report.phrases[0].coveredBeats).toBe(3)
    expect(report.phrases[0].totalBeats).toBe(3)
    expect(report.phrases[0].missingBeats).toEqual([])
  })

  it('flags a truncated anchor (prefix only) as not verbatim', () => {
    const truncated = PROMPT_OK.replaceAll(
      '穿藏青色连衣裙、扎低马尾的女性，二十五六岁，深棕低马尾#4A3B2A',
      '穿藏青色连衣裙、扎低马尾的女性',
    )
    const report = checkAnchorPhraseCoverage({ cardText: CARD, prompt: truncated })
    expect(report.ok).toBe(false)
    expect(report.phrases[0].verbatim).toBe(false)
    expect(report.phrases[0].coveredBeats).toBe(0)
  })

  it('flags punctuation drift as not verbatim', () => {
    const drifted = PROMPT_OK.replaceAll(
      '深棕低马尾#4A3B2A',
      '深棕低马尾 #4A3B2A',
    )
    const report = checkAnchorPhraseCoverage({ cardText: CARD, prompt: drifted })
    expect(report.ok).toBe(false)
    expect(report.phrases[0].verbatim).toBe(false)
  })

  it('names the beats that miss the anchor string', () => {
    const missing = PROMPT_OK.replace(
      '4–9s：穿藏青色连衣裙、扎低马尾的女性，二十五六岁，深棕低马尾#4A3B2A，缓缓转身。',
      '4–9s：她缓缓转身。',
    )
    const report = checkAnchorPhraseCoverage({ cardText: CARD, prompt: missing })
    expect(report.ok).toBe(false)
    expect(report.phrases[0].missingBeats).toEqual([1])
    expect(report.phrases[0].coveredBeats).toBe(2)
  })

  it('marks a card without anchor phrase as "no anchor in card" instead of a failure', () => {
    const report = checkAnchorPhraseCoverage({ cardText: '## 角色基准卡', prompt: PROMPT_OK })
    expect(report.noAnchorInCard).toBe(true)
    expect(report.ok).toBe(false)
    expect(formatAnchorCoverageReport(report)[0]).toContain('基准卡未声明 anchor phrase')
  })

  it('formats a readable QC line naming the missing beat', () => {
    const missing = PROMPT_OK.replace(
      '9–12s：穿藏青色连衣裙、扎低马尾的女性，二十五六岁，深棕低马尾#4A3B2A，正面定格。',
      '9–12s：正面定格。',
    )
    const lines = formatAnchorCoverageReport(checkAnchorPhraseCoverage({ cardText: CARD, prompt: missing }))
    expect(lines[0]).toContain('第3段')
    expect(lines[0]).toContain('2/3')
  })

  it('isVerbatimAnchor requires a contiguous exact substring', () => {
    expect(isVerbatimAnchor('红外套', '她穿着红外套走过')).toBe(true)
    expect(isVerbatimAnchor('红外套', '她穿着外套走过')).toBe(false)
    expect(isVerbatimAnchor('', '任意文本')).toBe(false)
  })
})
