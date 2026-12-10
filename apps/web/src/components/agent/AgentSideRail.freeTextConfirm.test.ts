import { describe, expect, it } from 'vitest'
import { classifyFreeTextIntent } from '@lnkpi/shared'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const src = readFileSync(join(here, './AgentSideRail.vue'), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/\/\/.*$/gm, '')
const send = src.slice(
  src.indexOf('async function sendMessage('),
  src.indexOf('async function sendMessage(') + 3000,
)

/**
 * 前端自由文本确认接线（FR-1 / AC3）。
 *
 * 规格：2026-12-09-one-confirm-video-chain-design.md FR-1。
 *
 * ⭐ 为什么前端这一层必须改（回代码核实后的发现）：
 * 既有接线（`AgentSideRail.vue:1902-1923`）把**任何**对话消息无条件作为
 * `note` 提交给 proposal 卡 ⇒ **「取消」会被当成确认** ⇒ 用户想撤销却被确认执行。
 * ⇒ 必须引入确定性意图判定（shared 的 `classifyFreeTextIntent`），
 *   decline 走 `decision:'decline'`，confirm/revise 走 answer，new_request 落回普通新轮。
 *
 * ⭐ 与服务端兜底的关系：
 * 前端走 `/answers`；服务端 `followUpPiRun` 走 `/runs/followup` ⇒ **两条路径不重叠**，
 * 前端负责主路径（对话页），服务端负责兜底（API 直调 / 移动端等非前端入口）。
 */

describe('前端自由文本意图接线（FR-1）', () => {
  it('接线引用了确定性意图判定（不得靠字符串 if 猜）', () => {
    expect(send).toContain('classifyFreeTextIntent')
  })

  it('取消类文本必须走 decline，不得走 answer（否则用户想撤销却被确认执行）', () => {
    expect(send).toContain("decision: 'decline'")
    // ⚠️ 判定必须**先于**决策与提交：
    //   ① 意图判定早于 decision 落定；
    //   ② decision 早于 proposal 分支的 submitAnswers（用 lastIndexOf 取该分支的提交点，
    //      因为更早的 question 分支也有一次 submitAnswers）。
    const iIntent = send.indexOf('classifyFreeTextIntent')
    const iDecision = send.indexOf("decision: 'decline'")
    const iSubmit = send.lastIndexOf('submitAnswers')
    expect(iIntent).toBeGreaterThan(-1)
    expect(iIntent).toBeLessThan(iDecision)
    expect(iDecision).toBeLessThan(iSubmit)
  })

  it('拒绝意图 ⇒ 走 decline 分支（结构化判据，非源码文本匹配）', () => {
    expect(classifyFreeTextIntent('取消', true).intent).toBe('decline')
    expect(classifyFreeTextIntent('先别做', true).intent).toBe('decline')
  })

  it('确认意图 ⇒ 走 answer', () => {
    expect(classifyFreeTextIntent('确认', true).intent).toBe('confirm')
  })

  it('修改意图 ⇒ 仍走 answer（带意见 note），但不算确认', () => {
    expect(classifyFreeTextIntent('换张图', true).intent).toBe('revise')
  })

  it('无 pending 门时判定为普通新请求（不劫持普通消息）', () => {
    expect(classifyFreeTextIntent('确认', false).intent).toBe('new_request')
  })
})
