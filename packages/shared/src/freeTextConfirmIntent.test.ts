import { describe, expect, it } from 'vitest'
import { classifyFreeTextIntent } from './freeTextConfirmIntent'

/**
 * 自由文本确认意图 · 验收锁（FR-1 / AC3）
 *
 * 规格：2026-12-09-one-confirm-video-chain-design.md FR-1 / AC3 + 变异自检①。
 */

describe('有活门时的意图判定', () => {
  it('明确确认词 ⇒ confirm', () => {
    expect(classifyFreeTextIntent('确认', true).intent).toBe('confirm')
    expect(classifyFreeTextIntent('确认', true).intent).toBe('confirm')
    expect(classifyFreeTextIntent('开始生成', true).intent).toBe('confirm')
    expect(classifyFreeTextIntent('按这个做', true).intent).toBe('confirm')
    expect(classifyFreeTextIntent('go', true).intent).toBe('confirm')
  })

  it('确认词带标点/空白仍能命中', () => {
    expect(classifyFreeTextIntent('  确认！  ', true).intent).toBe('confirm')
    expect(classifyFreeTextIntent('好的，确认。', true).intent).toBe('confirm')
  })

  it('全角文字被归一化后仍能命中', () => {
    expect(classifyFreeTextIntent('ＯＫ', true).intent).toBe('confirm')
  })

  it('否定词 ⇒ decline，且优先级高于确认词', () => {
    expect(classifyFreeTextIntent('取消', true).intent).toBe('decline')
    // ⚠️ 含「确认」的否定句必须判 decline，不能判 confirm。
    expect(classifyFreeTextIntent('先别做，确认一下', true).intent).toBe('decline')
    expect(classifyFreeTextIntent('不要了', true).intent).toBe('decline')
  })

  it('修改意图 ⇒ revise（不得进入执行）', () => {
    expect(classifyFreeTextIntent('换张图', true).intent).toBe('revise')
    expect(classifyFreeTextIntent('改一下时长', true).intent).toBe('revise')
  })

  it('拿不准 ⇒ unknown（fail-closed，不结算）', () => {
    expect(classifyFreeTextIntent('这个镜头再亮一点', true).intent).toBe('unknown')
  })

  it('unknown 必须与 confirm 严格区分（fail-closed：拿不准绝不判确认）', () => {
    // ⚠️ 这条锁专门防「unknown 被实现成 confirm」的退化——
    //   那是本模块最危险的变异（误判确认 ⇒ 误触发付费生成）。
    const r = classifyFreeTextIntent('这个镜头再亮一点', true)
    expect(r.intent).not.toBe('confirm')
    expect(r.intent).toBe('unknown')
  })

  it('未知文本即便含部分确认片段也不判确认', () => {
    expect(classifyFreeTextIntent('确认一下画面构图对不对', true).intent).not.toBe('confirm')
  })

  it('空文本 ⇒ unknown', () => {
    expect(classifyFreeTextIntent('', true).intent).toBe('unknown')
    expect(classifyFreeTextIntent('   ', true).intent).toBe('unknown')
  })
})

describe('无活门时的意图判定（不得把普通消息当确认）', () => {
  it('没有 pending 门 ⇒ 普通确认词也只是新请求', () => {
    expect(classifyFreeTextIntent('确认', false).intent).toBe('new_request')
    expect(classifyFreeTextIntent('开始生成', false).intent).toBe('new_request')
  })

  it('没有 pending 门 ⇒ 普通消息也是新请求', () => {
    expect(classifyFreeTextIntent('帮我拍个视频', false).intent).toBe('new_request')
  })

  it('没有 pending 门时否定词不特殊处理（无门可取消）', () => {
    expect(classifyFreeTextIntent('取消', false).intent).toBe('new_request')
  })
})

describe('变异自检①的关键场景（AC3）', () => {
  it('「确认，再拍一条片子」这类混合句：有门时判 confirm（后半句不另开新请求）', () => {
    const r = classifyFreeTextIntent('确认，再拍一条片子', true)
    expect(r.intent).toBe('confirm')
  })

  it('「确认」与「取消」不会互相吞掉（各判各的）', () => {
    expect(classifyFreeTextIntent('确认', true).intent).toBe('confirm')
    expect(classifyFreeTextIntent('取消', true).intent).toBe('decline')
  })
})
