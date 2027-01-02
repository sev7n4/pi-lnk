// D11 静态接线守卫（2027-01-02）：回合 error / SSE 断流后前端 busy 是残留态，
// 用户再发消息曾被 queueDraftAsPending 静默吞进本地队列（零网络请求、零提示，s3 CDP 抓包实证）。
//
// 本文件锁**接线契约**，不锁字面量：
//  - J1 send() 的 agentBusy 分支必须先对账（resolveStaleBusyTurn）再挂队列；
//  - J2 onComposerSubmit() 与 send() 复用同一接线函数（回车与按钮不分叉）；
//  - J3 resolveStaleBusyTurn 先判定（isStaleBusyTurn）后清场，且必须有 threadId 守卫与 probe；
//  - J4 清场序列完整（finishStreaming / agentStream.reset / releaseObserverTurn /
//    activeRunScope 置空 / reconcileLatestAssistant）。
// 定点提取风格沿用 composerSteerButton.test.ts（禁全局剥注释的全量正则）。
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { requireFnBody } from './sfcSource'

const here = dirname(fileURLToPath(import.meta.url))
const sfc = readFileSync(join(here, 'AgentSideRail.vue'), 'utf8')

describe('发送入口 stale-busy 对账接管（D11）', () => {
  it('J1：send() 的 agentBusy 分支先对账再挂队列', () => {
    const body = requireFnBody(sfc, 'async function send()')

    // 有效性配对：对账与挂队列两条接线都在
    expect(body, 'send() 未接线 resolveStaleBusyTurn —— D11 静默吞消息回归').toContain(
      'resolveStaleBusyTurn',
    )
    expect(body).toContain('queueDraftAsPending')

    // 顺序契约：对账先于挂队列（否则 busy 残留时消息先被吞，对账形同虚设）
    const probeAt = body.indexOf('resolveStaleBusyTurn')
    const queueAt = body.indexOf('queueDraftAsPending')
    expect(probeAt, 'send() 先挂队列后对账 ⇒ 残留 busy 时消息仍被静默吞掉').toBeLessThan(queueAt)
  })

  it('J2：onComposerSubmit() 与 send() 复用同一接线函数', () => {
    const body = requireFnBody(sfc, 'async function onComposerSubmit()')
    expect(
      body,
      'onComposerSubmit() 未接线 resolveStaleBusyTurn —— 回车与按钮分叉出两套 busy 语义',
    ).toContain('resolveStaleBusyTurn')
    expect(body).toContain('queueDraftAsPending')
  })

  it('J3+J4：resolveStaleBusyTurn 守卫 → probe → 判定 → 清场序列完整', () => {
    const body = requireFnBody(sfc, 'async function resolveStaleBusyTurn()')

    // 守卫：无 threadId 无法对账 ⇒ 不接管（零开销直通）
    expect(body, 'resolveStaleBusyTurn 缺 threadId 守卫 ⇒ threadId 为空时会拿空串发 probe').toMatch(
      /!\s*agentThreadId\.value/,
    )

    // probe：必须复用既有双源裁决端点，禁自造第二份对账
    expect(body, 'resolveStaleBusyTurn 未调用 fetchRuntimeReconcile').toContain(
      'fetchRuntimeReconcile',
    )

    // 判定先于清场：isStaleBusyTurn 为 false 时绝不触碰流状态
    const probeAt = body.indexOf('fetchRuntimeReconcile')
    const judgeAt = body.indexOf('isStaleBusyTurn')
    const finishAt = body.indexOf('agent.finishStreaming')
    expect(judgeAt, '缺 isStaleBusyTurn 判定 ⇒ probe 返回 active 也会误接管').toBeGreaterThan(-1)
    expect(finishAt, '缺 agent.finishStreaming ⇒ 接管后 isStreaming 残留，busy 永不解除').toBeGreaterThan(-1)
    expect(
      judgeAt,
      'isStaleBusyTurn 判定排在 finishStreaming 之后 ⇒ active 回合也会被清场',
    ).toBeLessThan(finishAt)
    expect(probeAt).toBeLessThan(judgeAt)

    // 清场序列（对齐 reconnectStream 同款）：缺一项残留态就清不干净
    expect(body).toContain('agentStream.stop()')
    expect(body).toContain('agentStream.reset()')
    expect(body).toContain('releaseObserverTurn')
    expect(body).toContain('activeRunScope.value = null')
    // ⭐ 必须是单次拉取形态（maxPolls=0）：默认 36 轮询 × 5s ≈ 3min ⇒ 接管后用户消息
    //   被对账轮询静默阻塞数分钟才发出（trial8 生产实证）——与 D11 要消灭的「静默不发」同族。
    expect(body).toContain('reconcileLatestAssistant(0)')

    // 接管提示：接管是「语义变化」，必须让用户看见（s3 缺陷的一半正是零提示）
    expect(body).toContain('STALE_BUSY_TAKEOVER_HINT')
  })
})
