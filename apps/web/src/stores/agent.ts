import { defineStore } from 'pinia'
import { computed, reactive, ref } from 'vue'
import {
  type AgentChatMessage,
  type AgentMessageMetadata,
  type CanvasAction,
  LinkedCanvasOutputSchema,
  type LinkedCanvasOutput,
  type SidebarAttachment,
  type CreditTxEvent,
  validateSidebarAttachments,
} from '@lnkpi/shared'
import { parsePersistedToolCalls } from '@/components/agent/agentCanvasOutputs'
import { summarizeToolArgs } from '@/components/agent/toolArgSummary'
import { recordGenerationSettledCredit } from '@/composables/useProposalNodeData'
import {
  applyCanvasAction,
  applyExplore,
  applyNodeStatus,
  applyPhaseHint,
  applyStep,
  applyStructuredError,
  applyTaskUpdate,
  applyTextReplaceStage,
  applyThinking,
  applyToolCall,
  applyTurnSettled,
  applyTurnUsage,
  createExecutionTrace,
  finalizeExecutionTrace,
  replayExecutionTraceEvents,
  replaySvgCardPresentation,
  replayNodeGraphPresentation,
  applyTurnInterrupted,
  type ExecutionTraceState,
} from '@/components/agent/executionTraceReducer'
import {
  applyTimelineEvent,
  createTurnTimeline,
  finalizeTurnTimeline,
  reconcileTimelineInterruption,
  refreshTimelineSummary,
  replayTimelineEvents,
  retireStaleQuestionParts,
  type InterruptionSummary,
  type TimelineEvent,
  type TimelinePart,
  type TurnTimeline,
} from '@/components/agent/turnTimeline'
import { reportWaitStarted, reportWaitResolved } from '@/components/agent/waitTelemetry'
import { resolveArtifactNodeTitle } from '@/components/agent/artifactMeta'
import type { AgentPresentationEnvelope } from '@/components/agent/presentation/types'
import { useAuthStore } from '@/stores/auth'
import { randomId } from '@/utils/randomId'

export interface AgentStreamMessage {
  id: string
  role: 'user' | 'assistant'
  content: string
  /**
   * 消息真实时间（服务端 `AgentChatMessage.createdAt` 字符串，loadHistory 透传）。
   * 供分享快照使用真实消息时刻，而非「分享那一刻」。本地刚发出的实时消息在回写前为空。
   */
  createdAt?: string | number
  /**
   * pi 会话内该消息对应的 entry id（来自 `pi_message_end` 事件）。
   * ③ 重跑用：作为 `branchFromEntryId` 让后端 fork 出「截断到本条之前」的新分支线程。
   * 仅 user 消息会带（助手消息的 entryId 无重跑语义）。
   */
  entryId?: string
  /**
   * D5（P3）：排队中标记（历史面）。数据源=server getMessages：2026-11-11 起
   * **权威终态优先**（consumedAt/reconciled 驱动，服务端已消费即 queued=false），
   * 读时派生降级为 consumedAt==NULL 行的 legacy fallback（服务端完成派生后再透传）
   * ⇒ 可直接渲染徽标；实时清除走 consumeQueued（turn_ack{messageId}）与
   * markMessageUtteranceConsumed（user_utterance_consumed{entryId}）。本地直发气泡
   * 不入此状态（实时反馈由 turnRefusal callout 承载），刷新后由历史行恢复。
   */
  queued?: boolean
  /**
   * 2026-11-11 滞留终态（历史面 + user_utterance_stuck 实时）：queued=true 且
   * reconciled=true ⇒ 徽标显「未接住」（绝不因「有后续回答」而误显已发送）。
   */
  reconciled?: boolean
  streaming?: boolean
  textReplaceHistory?: string[]
  executionTrace?: ExecutionTraceState
  presentation?: AgentPresentationEnvelope
  attachments?: SidebarAttachment[]
  attachmentRefKeys?: string[]
  /**
   * SEL-REF：本条消息发出时随请求上行的画布选中节点 id 集合（**发送瞬间的快照**）。
   * 仅作**本地留档**（审计/降级文案）——回执 chip 的数据源是下面的
   * `selectionBindingConfirmed`，因为前端读不到服务端的开关状态。
   * 空/缺省 ⇒ 该条无回执。
   */
  selectionNodeIds?: string[]
  /**
   * SEL-REF：**服务端确认**本轮实际注入了哪些节点（`selection_binding` 事件）。
   * 这是回执的**唯一**数据源 —— 缺省即代表服务端没注入，chip 不渲染
   * （评审 C1：按本地快照渲染会让回执在开关关闭时仍在说谎）。
   */
  selectionBindingConfirmed?: Array<{ id: string; type: string; title: string }>
  linkedOutputs?: LinkedCanvasOutput[]
  canvasActions?: CanvasAction[]
  /**
   * P4-T3（M1 投影重建）：本地气泡的**push 时刻**（epoch ms）。服务端行没有该字段。
   * 用途：loadHistory 合并时的去重/覆盖判定窗口（同 content ±60s ⇒ 同一条发言；
   * assistant 行 createdAt ≥ 本地起点 ⇒ 权威行已覆盖陈旧流式气泡）。
   */
  localCreatedAt?: number
  /**
   * P1（agent-turn-timeline-design §4）：有序时间线模型层。`parts` 顺序 = 事件到达序，
   * 唯一真相，替代「trace 步骤 + 独立 body + 独立产物」的槽位拼装。flag `turn_timeline`
   * 关闭时**不创建**（零成本），渲染层按 flag 切流。
   */
  timeline?: TurnTimeline
}

/**
 * 持久化行（后端 AgentMessage 行 → 前端）的真实形状。
 *
 * ⚠️ **不能用交叉类型 `AgentChatMessage & { metadata?: string | null }`**：
 * shared 的 `AgentChatMessage` 已声明 `metadata?: string` 与 `linkedOutputs?: string`，
 * 交叉后再改写这两个属性 ⇒ TS 判定冲突、**整个交叉类型失效**，
 * 于是任何对象都传不进 `loadHistory`（表现为测试里报 TS2322「不兼容」，
 * 但字面量字段其实逐个都对）。
 *
 * 真相是「后端 JSON 字段可能为 null」——这是比shared 声明更宽的运行时事实。
 * 用 Omit 先摘掉原声明再重写，冲突消失，类型恢复可用。
 */
export type PersistedAgentMessage = Omit<AgentChatMessage, 'metadata' | 'linkedOutputs'> & {
  linkedOutputs?: string | null
  metadata?: string | null
  /**
   * 2026-11-11 消费终态透出：对账判定滞留（queued=true && consumedAt=NULL 时显「未接住」）。
   * 服务端 JSON 透传，shared 声明未跟上 ⇒ 在此放宽（运行时事实更宽，见上方注释）。
   */
  reconciled?: boolean
  /** 「已接住」权威时刻（ISO）。queued=false 时它即翻转依据；前端不直接消费。 */
  consumedAt?: string | null
}

/**
 * 本地消息 id 的唯一生成口（multi-device Task 3 · R6）。
 *
 * 旧实现 `msg-${Date.now()}` 在**同一毫秒**内多次调用必撞（同 tick 的 user +
 * assistant 气泡、插话气泡与正常发送同刻），撞 id ⇒ `v-for :key` 重复 ⇒
 * Vue DOM 复用错位 ⇒ 肉眼「消息顺序乱」。
 *
 * ⚠️ 生产是 `http://`（非安全上下文）⇒ `crypto.randomUUID` 不可用（[SecureContext]
 * 限定）⇒ **不得裸调它**：守卫 `randomId.guard.test.ts` 会拦下（历史上三次踩坑
 * 都是「点完一律提交失败、nginx 侧 0 请求」——请求根本没发出去）。统一走
 * `randomId()`：它自带「时间戳 + 随机串」降级，那条降级路径才是生产主路径，
 * 不是防御性代码（守卫：agent.messageIdentity.test.ts）。
 * Task 9 的 `clientId` 复用本函数（plan「Interfaces · Produces」）。
 */
export function nextLocalMessageId(): string {
  return `msg-${randomId()}`
}

export const useAgentStore = defineStore('agent', () => {
  const messages = ref<AgentStreamMessage[]>([])
  const isStreaming = ref(false)
  /** Q2（2026-10-14）：本回合实时预估积分（usage_delta 事件逐段覆盖，turn 结束清位）。
   * 状态行 running 段「预估 -N积分」数据源；纯展示预估，P2 落账后由 settled 权威值替代。 */
  const liveEstimatedCredits = ref<number | null>(null)
  /**
   * 本会话累计已消耗积分（2026-11-03，对齐 WorkBuddy「已消耗 ◇N」底部常驻条）。
   * 口径：各 assistant 回合的 turn_settled **权威结算值**求和（released 全退不计），
   * 流式期间叠加当前回合的实时预估（liveEstimatedCredits；settle 到达即被权威值替代，
   * 不重不漏——结算前该回合不在 settled 求和里，结算后 live 已清零）。
   * 数据随 executionEvents 重放还原（历史加载后累计值自动重建），无独立落库状态。
   */
  const sessionConsumedCredits = computed(() => {
    if (creditTxSeen.value) {
      // Epic 1（2026-11-03）：credit_tx 单一口径驱动（文本/生成/退款同路径）。
      // 仍叠加当前回合实时预估（liveEstimatedCredits），结算到达即被 credit_tx 文本费替代，不重不漏。
      const live = liveEstimatedCredits.value ?? 0
      return Math.max(0, Math.round(-creditTxSpend.value + live))
    }
    let total = 0
    for (const m of messages.value) {
      const settled = m.role === 'assistant' ? m.executionTrace?.settled : undefined
      if (!settled || settled.released) continue
      if (typeof settled.credits === 'number' && Number.isFinite(settled.credits)) {
        total += settled.credits
      }
    }
    if (liveEstimatedCredits.value != null) total += liveEstimatedCredits.value
    return total
  })
  /**
   * Epic 1（2026-11-03）：本会话经 `credit_tx` 实时累计的**有符号净扣费**。
   * `consume` 为负、`refund` 为正；`已消耗` 取 `-creditTxSpend` 的非负部分。
   * 见 `trackCreditTx`；与 `sessionConsumedCredits` 旧口径互斥（同一会话只走一条），
   * 避免文本费被 `turn_settled` 与 `credit_tx` 双重计入。
   */
  const creditTxSpend = ref(0)
  /**
   * 本会话是否已进入 `credit_tx` 模式（收到任一帧即置位）。置位后常驻条改由
   * `credit_tx` 单一口径驱动（文本 + 生成 + 退款同路径，根治「生成费漏显 + 双计」）。
   * flag=off 时永不置位 ⇒ 退化为旧口径，与现状一致。
   */
  const creditTxSeen = ref(false)
  /**
   * 全局幂等集：`txId` = `pointTransaction.id`；断线重连/重放不重复计入（C5）。
   * 跨会话保留——交易主键全局唯一，新会话出现新 `txId` 不会被误杀。
   */
  const seenTxIds = new Set<string>()
  // Epic 5 Task 11（2026-11-04）：跨会话消耗漂移告警——余额降幅显著大于本会话累计
  // 扣费 ⇒ 差额来自其他会话/后台扣费，显式提示防用户误判 bug（M2/M4 防御）。
  const crossSessionSpend = ref(0)
  /**
   * Epic 3（2026-11-03）：按 `category` 累计本会话已消耗（绝对值），用于常驻条
   * 「共消耗 N（对话 M · 生成 K）」拆分。consume 累加、refund 回减（C5 幂等已保证
   * 同 txId 不重复计入，故此处无需再判重）。
   */
  const creditTxByCategory = reactive<Record<string, number>>({})
  /** 常驻条摘要拆分口径：文本费 + 生成费（image/audio/video/other 合计）。 */
  const creditSplit = computed(() => {
    const text = creditTxByCategory['text'] ?? 0
    const generation = ['image', 'audio', 'video', 'other'].reduce(
      (sum, c) => sum + (creditTxByCategory[c] ?? 0),
      0,
    )
    return { text: Math.round(text), generation: Math.round(generation) }
  })
  /**
   * 等待态单一真相的查询侧（根治规格 2026-10-28）：当前处于 `pending_confirm` 的
   * proposal part（来自上游 `waiting_user` 事件，时间线 reducer 已把它收敛成 part）。
   * 画布节点内联确认面 / 对话流内联卡 / 底部状态行都只读它，不再用 `blockingWait` 这类
   * 并行 store 态。返回最后一个含 pending_confirm proposal 的 assistant 消息里的该 part。
   */
  const pendingProposal = computed(() => {
    for (let i = messages.value.length - 1; i >= 0; i -= 1) {
      const m = messages.value[i]
      if (m.role === 'assistant' && m.timeline) {
        const p = m.timeline.parts.find(
          (part): part is Extract<TimelinePart, { kind: 'proposal' }> =>
            part.kind === 'proposal' && part.status === 'pending_confirm',
        )
        if (p) return p
      }
    }
    return null
  })
  /**
   * 等待态单一真相的查询侧（ask_user）：当前处于 `pending_answer` 的 question part
   * （来自上游 `ask_user` 事件，时间线 reducer 已把它收敛成 part）。`AskUserCard` 与
   * 对话流内联卡都只读它，不再用 `pendingAskUser` 这类并行组件 ref。
   */
  const pendingQuestion = computed(() => {
    for (let i = messages.value.length - 1; i >= 0; i -= 1) {
      const m = messages.value[i]
      if (m.role === 'assistant' && m.timeline) {
        const p = m.timeline.parts.find(
          (part): part is Extract<TimelinePart, { kind: 'question' }> =>
            part.kind === 'question' && part.status === 'pending_answer',
        )
        if (p) return p
      }
    }
    return null
  })
  /**
   * P2「会话恢复中」：vendor `retry_scheduled{recovery:true}` 标记经 recovery 事件透传。
   * 瞬时态——真实进度事件（activity/tool_call）或回合结束（agent_end/error）清位，
   * 由组件层事件开关维护，这里只存值；状态行据此显示「会话恢复中」而非「上游响应超时」。
   */
  const recovering = ref(false)
  /** P1 状态行：最近一次 text_delta 时间戳（waiting 文本静默 ≥2s 判定用） */
  const lastTextDeltaAt = ref(0)
  /**
   * TURN-IDENTITY PR3：本回合发言**没有被受理**（服务端结构化拒绝 `turn_not_submitted`）。
   *
   * 存在理由：409（上游 LaneBusy）此前被 Nest 静默吞掉，用户看到的是「消息发出去了、
   * 界面在转圈、最后冒出一个别人的回答」。现在服务端把拒绝结构化下发，前端就必须
   * **把状态说清楚**——「已并入进行中的任务」与「当前无法插话」是两种截然不同的
   * 用户预期，混成一句「处理中」等于没说。
   *
   * 瞬时态：新回合开始（`addUserMessage`）时清位，不会跨回合误显示。
   */
  // prompt_failed（2026-11-29）：pi-runtime 不可达 / 413，消息未被受理；复用拒绝条展示，
  // 关键是让 isTurnTerminal(turn_not_submitted) 收口 streaming，避免「正在准备…」永转。
  type TurnRefusalReason = 'not_idle' | 'not_steerable' | 'duplicate_intent' | 'prompt_failed'
  /** 2026-11-28：服务端去重命中的真实事实（含被拒原话，供「仍要发送」复用）。 */
  type TurnRefusalDetail = {
    message?: string
    status?: string
    createdAt?: string
    hasResult?: boolean
  }
  const turnRefusal = ref<TurnRefusalReason | null>(null)
  const turnRefusalDetail = ref<TurnRefusalDetail | null>(null)
  /** P1 状态行：本回合错误原文（渲染层经 failureReason 映射为人话，禁用 JSON 工具摘要） */
  const turnError = ref<unknown>(null)

  function setTurnRefusal(reason: TurnRefusalReason | null, detail?: TurnRefusalDetail | null) {
    turnRefusal.value = reason
    turnRefusalDetail.value = detail ?? null
  }
  /**
   * PR1「让 Agent 诊断」：诊断抽屉点按钮后由 CanvasPage provide 写入预填文案，
   * AgentSideRail 消费后写入 composer 并聚焦（**不自动发送**——发送是用户显式意图）。
   * 单槽：写入即覆盖上一条未消费的预填（抽屉是单例，不会并发两条）。
   */
  const pendingDiagnosticText = ref<string | null>(null)

  function lastAssistant(): AgentStreamMessage | undefined {
    return [...messages.value].reverse().find((m) => m.role === 'assistant')
  }

  function ensureExecutionTrace() {
    const last = lastAssistant()
    if (!last) return
    if (!last.executionTrace) {
      last.executionTrace = createExecutionTrace()
    }
  }

  /**
   * 在**最后一条 assistant 消息之前**插入一条 user 消息。
   *
   * 用途（2026-10-21）：插话（steer / followUp）被模型真正消费的那一刻补建用户气泡。
   * 插话走队列 API，本地**不**插入气泡 ⇒ 模型消费后对话流里会出现
   * 「用户说了话、却没有用户气泡」的空洞。
   *
   * 为什么不能直接用 {@link addUserMessage}：
   *  ① 它 push 到**末尾** —— 而流式中 assistant 气泡已存在且持续累积正文，
   *     追加到末尾会让用户气泡排到 assistant **之后**（顺序错乱：模型的回答
   *     会显示在用户那句话前面）。
   *  ② 它会**重置回合级瞬态**（propose 置位 / blockingWait / recovering /
   *     turnError / turnRefusal）—— 插话发生在**本轮中途**，重置这些等于
   *     把本轮的阻塞等待与失败态一起抹掉。
   *
   * 也没有 assistant 气泡可插（极少见：流已断）⇒ 退化为追加到末尾。
   */
  function insertUserMessageBeforeAssistant(
    content: string,
    extras?: {
      entryId?: string
      attachments?: SidebarAttachment[]
      attachmentRefKeys?: string[]
      selectionNodeIds?: string[]
      /** 2026-11-11：user_utterance_queued 插入的插话气泡带排队标记（消费后翻 false）。 */
      queued?: boolean
    },
  ) {
    let at = messages.value.length
    for (let i = messages.value.length - 1; i >= 0; i -= 1) {
      const m = messages.value[i]
      if (m && m.role === 'assistant') {
        at = i
        break
      }
    }
    const msg: AgentStreamMessage = {
      id: nextLocalMessageId(),
      role: 'user',
      content,
      ...(extras?.entryId ? { entryId: extras.entryId } : {}),
      ...(extras?.queued ? { queued: true } : {}),
      ...(extras?.attachments?.length
        ? { attachments: extras.attachments.map((attachment) => ({ ...attachment })) }
        : {}),
      ...(extras?.attachmentRefKeys?.length ? { attachmentRefKeys: [...extras.attachmentRefKeys] } : {}),
      ...(extras?.selectionNodeIds?.length ? { selectionNodeIds: [...extras.selectionNodeIds] } : {}),
    }
    messages.value.splice(at, 0, msg)
    return msg
  }

  function addUserMessage(
    content: string,
    extras?: {
      attachments?: SidebarAttachment[]
      attachmentRefKeys?: string[]
      selectionNodeIds?: string[]
    },
  ) {
    // 新回合开始：重置回合级状态行信号（恢复态 / 文本时间戳 / 失败态）
    recovering.value = false
    lastTextDeltaAt.value = 0
    turnError.value = null
    // TURN-IDENTITY PR3：新回合开始清掉「发言被拒」瞬时态，避免跨回合误显示
    turnRefusal.value = null
    turnRefusalDetail.value = null
    messages.value.push({
      id: nextLocalMessageId(),
      role: 'user',
      content,
      // P4-T3（M1）：push 时刻留档，供 loadHistory 合并去重用（同 content ±60s 窗）
      localCreatedAt: Date.now(),
      attachments: extras?.attachments?.map((attachment) => ({ ...attachment })),
      attachmentRefKeys: extras?.attachmentRefKeys ? [...extras.attachmentRefKeys] : undefined,
      // SEL-REF：复制一份，避免外部数组后续被改（选中态是 reactive 的）
      selectionNodeIds: extras?.selectionNodeIds?.length ? [...extras.selectionNodeIds] : undefined,
    })
  }

  /**
   * SEL-REF：接收服务端 `selection_binding` 确认，挂到**最近一条 user 消息**。
   *
   * 为什么不用本地 id 快照当数据源（评审 C1）：前端读不到 Nest 的
   * `SEL_REF_ENABLED`。若按本地快照渲染，V1 默认态（off）下用户照样看到
   * 「已绑定 N 个选中节点」，而提示词里 0 字节注入 —— 回执是信任担保，
   * 担保说谎会引导用户去问无关问题。
   *
   * 空数组 ⇒ **不写**字段（区分「服务端明确没注入」与「事件还没到」：
   * 前者 chip 不渲染，后者 chip 暂不显示，都不该显示成「已绑定」）。
   */
  function confirmSelectionBinding(nodes: Array<{ id: string; type: string; title: string }>) {
    if (!nodes.length) return
    for (let i = messages.value.length - 1; i >= 0; i -= 1) {
      const m = messages.value[i]
      if (m.role === 'user') {
        messages.value[i] = { ...m, selectionBindingConfirmed: nodes.map((n) => ({ ...n })) }
        return
      }
    }
    // 没有 user 消息可挂 ⇒ 忽略（不得凭空造消息）
  }

  function startAssistantMessage() {
    // Q2：新回合开始，清掉上一回合的实时预估（状态行只显示本回合消耗）
    liveEstimatedCredits.value = null
    const msg: AgentStreamMessage = {
      id: nextLocalMessageId(),
      role: 'assistant',
      content: '',
      // P4-T3（M1）：流式气泡起点留档——历史里出现「晚于起点」的 assistant 权威行
      // ⇒ 本气泡是重连后的陈旧残留，合并时让位（agent.mergeHistory.test ⑤）
      localCreatedAt: Date.now(),
      streaming: true,
      textReplaceHistory: [],
      executionTrace: createExecutionTrace(),
    }
    messages.value.push(msg)
    return msg
  }

  /**
   * 写当前 assistant 消息的 presentation（spec §4.6 第 2 跳）。
   *
   * ⚠️ `presentation` 是**单值**字段：同一轮 agent 产出两张 svg_card 时**后者覆盖前者**。
   * 这是刻意选择而非疏漏 —— spec §4.6 已定；不引入卡片数组是因为刷新恢复路径
   * （Task 6）只恢复最后一张，落库侧同样没有多卡槽位。
   * 回归锁：`agent.setPresentation.test.ts` 的「同轮第二张卡覆盖第一张」。
   *
   * 无 assistant 消息时静默忽略：与 `appendText` 同款兜底，
   * 避免事件竞态（流早于 startAssistantMessage 到达）打断整条流。
   */
  /**
   * presentation kind 的**优先级**（数字越大越优先）。
   *
   * ⚠️ 为什么需要它（2026-07-23 修node_graph 被覆盖）：
   *   `render_canvas_view` 现在**双写** `node_graph` + `svg_card`，实时路径会**依次**调两次
   *   `setPresentation`。而 `presentation` 是**单值**字段（见上方注释）⇒ 后者无条件覆盖前者
   *   ⇒ 线上实际显示的是静态 SVG，A 方案（node_graph 优先）**在实时路径完全失效**。
   *
   * ⚠️ 只对**不同 kind** 生效；同 kind 仍是「后者覆盖前者」
   *   （既有回归锁「同轮第二张卡覆盖第一张」必须继续绿，见 `agent.setPresentation.test.ts`）。
   */
  const PRESENTATION_KIND_PRIORITY: Record<string, number> = {
    node_graph: 2, // Vue Flow 节点图 = 结构化、可交互，是本项目的目标形态
    svg_card: 1, // 静态 SVG = 降级兜底
  }

  function setPresentation(presentation: AgentPresentationEnvelope) {
    const last = lastAssistant()
    if (!last) return
    const incoming = PRESENTATION_KIND_PRIORITY[presentation.kind] ?? 0
    const current = last.presentation
    const currentRank = current ? (PRESENTATION_KIND_PRIORITY[current.kind] ?? 0) : -1
    // 同 kind（rank 相同）或没有更高优先级的新 kind ⇒ 按既有语义覆盖
    if (incoming >= currentRank) last.presentation = presentation
  }

  /**
   * 画布节点实况注册表（2026-12-31 跨回合 propose 产物卡错显修复）：
   * nodeId → { nodeType, title }，只存结构化字段（`node.type` / `node.data.title`，
   * 零造数）。喂入通道 = AgentSideRail.reconcileFromNodes 的既有画布快照
   * （CanvasPage 每次 canvasData 变化都会推送）⇒ live 建卡点（waiting_user resolved）
   * 查 pendingNodeMeta 落空时经 nodeMetaLookup 读此表。
   * 内存态；会话切换无需清空（键为节点 id，跨会话不冲突，重复 upsert 幂等）。
   */
  const canvasNodeMetaById = new Map<string, { nodeType?: string; title?: string }>()
  const nodeMetaLookup: TurnTimeline['nodeMetaLookup'] = (nodeId) =>
    canvasNodeMetaById.get(nodeId)

  /**
   * P1（agent-turn-timeline-design §5-P1）：与 trace 并行的事件喂入。
   * flag `turn_timeline` 关闭时**直接返回**（零成本，旧 trace 路径完全不受影响）。
   * 自举创建消息上的 timeline（与 ensureExecutionTrace 同形），再 applyTimelineEvent 落 parts。
   */
  function feedTimeline(event: TimelineEvent) {
    const last = lastAssistant()
    if (!last) return
    if (!last.timeline) {
      last.timeline = createTurnTimeline()
      last.timeline.nodeMetaLookup = nodeMetaLookup
    }
    // T4 打点：waiting_user{resolved} ⇒ 先捕获等待中的 proposal part（callId+startedAt），
    // 应用后若翻 confirmed 则上报等待时长（时长取自 part.startedAt，无并行状态）。
    let resolvedProposal: { callId: string; startedAt: number } | null = null
    if (event.type === 'waiting_user' && event.data.status === 'resolved') {
      const wait = pendingProposal.value
      if (wait && wait.status === 'pending_confirm' && wait.callId) {
        resolvedProposal = { callId: wait.callId, startedAt: wait.startedAt }
      }
      // 跨消息单门（W1c-R2）：resolved 是终态裁决，对更早 assistant 消息的 timeline
      // 幂等重放同一事件——旧消息里同 callId 的残留活卡（断流/恢复双消息并存）
      // 一并翻终态，铲除「旧消息活卡 + 恢复补建卡」双卡同屏温床
      // （生产 cmwta4mxl09b2ld014nml823m 用户连点两次实证）。reducer 按 callId
      // 精确匹配 + 全量幂等，非目标 callId 与已终态 part 零改动。
      for (const m of messages.value) {
        if (m === last || m.role !== 'assistant' || !m.timeline) continue
        applyTimelineEvent(m.timeline, event)
      }
    }
    applyTimelineEvent(last.timeline, event)
    // D1（2026-11-11）：turn_interrupted 是纯终态事件，无其它副作用，故由此漏斗统一
    // 落到两个呈现通道 —— timeline（主路径）与 executionTrace（flag 关闭时的回落视图）。
    // 放在这里而非各组件里重复判定，保证实时与重放（replayExecutionTraceEvents 同款
    // case）两路同源；否则回落视图仍会被 finalizeExecutionTrace 翻成「✓ 完成」。
    if (event.type === 'turn_interrupted' && last.executionTrace) {
      applyTurnInterrupted(last.executionTrace)
    }
    if (resolvedProposal) {
      reportWaitResolved('proposal', resolvedProposal.callId, 'confirmed', resolvedProposal.startedAt)
    }
  }

  function appendText(text: string) {
    // text_delta落点：刷新最近文本时间戳（waiting 的文本静默判定依赖它）
    lastTextDeltaAt.value = Date.now()
    const last = lastAssistant()
    if (last) {
      last.content += text
      feedTimeline({ type: 'text_delta', data: { text } })
    }
  }

  /**
   * 回合级提示：**先确保存在 assistant 消息**，再落文本（2026-10-08）。
   *
   * 为什么需要它：`appendText` 在**没有 assistant 消息时静默 no-op**
   * （`if (last) last.content += text`，见其上方注释「无 assistant 消息时静默忽略」）。
   * 而「本轮一个事件都没收到」时 assistant 消息**压根不会被创建**
   * ⇒ 任何以 `appendText` 落地的兜底文案都落不了地、无声消失。
   *
   * 生产事故（2026-10-07）：run 被 vendor 以 `LaneBusy` 拒掉 ⇒ 零事件；
   * SSE 9ms 后断开 ⇒ 前端的「异常结束」兜底分支又全部以
   * `last?.role === 'assistant'` 为前提而全部落空 ⇒ 用户屏幕上什么都不出现。
   *
   * 语义边界：**不改变** `appendText` 本身的静默行为（多个既有调用方依赖它），
   * 只为「回合收尾提示」这一类必须可见文案的场合提供有保障的通道。
   */
  function appendTurnNotice(text: string) {
    if (!lastAssistant()) startAssistantMessage()
    appendText(text)
  }

  function replaceAssistantText(text: string) {
    const last = lastAssistant()
    if (!last) return
    last.textReplaceHistory = [...(last.textReplaceHistory ?? []), text]
    last.content = text
    ensureExecutionTrace()
    if (last.executionTrace) {
      applyTextReplaceStage(last.executionTrace, text)
    }
    feedTimeline({ type: 'text_replace', data: { text } })
  }

  function beginToolCall(call: { toolCallId?: string; name: string; args?: unknown }) {
    const last = lastAssistant()
    if (!last) return
    ensureExecutionTrace()
    if (last.executionTrace) {
      applyToolCall(last.executionTrace, call.name, undefined, {
        toolCallId: call.toolCallId,
        args: summarizeToolArgs(call.name, call.args),
      })
    }
    feedTimeline({ type: 'tool_call', data: { toolCallId: call.toolCallId, name: call.name, args: call.args } })
  }

  function endToolCall(toolCallId: string | undefined, name: string, result?: unknown, isError?: boolean) {
    const last = lastAssistant()
    if (!last) return
    ensureExecutionTrace()
    if (last.executionTrace) {
      applyToolCall(last.executionTrace, name, result, { toolCallId, isError: isError === true })
    }
    feedTimeline({ type: 'tool_result', data: { toolCallId, name, result, isError: isError === true } })
  }

  function trackCanvasAction(action: CanvasAction) {
    ensureExecutionTrace()
    const last = lastAssistant()
    if (last?.executionTrace) {
      applyCanvasAction(last.executionTrace, action)
    }
    feedTimeline({ type: 'canvas_action', data: action })
  }

  function trackNodeStatus(data: { nodeId: string; status: string; url?: string }) {
    ensureExecutionTrace()
    const last = lastAssistant()
    if (last?.executionTrace) {
      applyNodeStatus(last.executionTrace, data)
    }
    feedTimeline({ type: 'node_status', data })
  }

  /**
   * 生成等待进度（2026-10-18 上游对齐）：run_* / propose 阻塞期的 onUpdate 快照
   * 经 tool_execution_update 派生为 generation_progress，落到持有该 nodeId 的
   * timeline artifact part 上（归属判定同 backfillTimelineNodeStatus：从最新往回找，
   * 找不到不伪造）。非终态事件，不刷新摘要快照。
   */
  function trackGenerationProgress(data: { nodeId?: string; elapsedMs?: number }) {
    if (!data?.nodeId || typeof data.elapsedMs !== 'number') return
    for (let i = messages.value.length - 1; i >= 0; i -= 1) {
      const m = messages.value[i]
      if (!m || m.role !== 'assistant' || !m.timeline) continue
      const owns = m.timeline.parts.some(
        (p) => p.kind === 'artifact' && p.nodeId === data.nodeId,
      )
      if (!owns) continue
      applyTimelineEvent(m.timeline, {
        type: 'generation_progress',
        data: { nodeId: data.nodeId, elapsedMs: data.elapsedMs },
      })
      return
    }
  }

  /**
   * 晚到生成状态回填时间线（2026-10-17 产物体验补全）。
   *
   * 背景：`node_status` SSE 事件当前**无服务端生产者**；回合流关闭后仍在生成的异步任务
   * （图片/视频常见），其终态没有任何通道进入时间线 ⇒ artifact part 永远停在
   * pending/running（无缩略图、无定位按钮）——这是「回合结束后产物消失」的根因之一。
   * useGenerationPolling 拿到权威终态后经本方法回填。
   *
   * 归属判定（关键）：从最新往回找「timeline 已持有该 nodeId artifact part」的
   * assistant 消息——产物归属**发起回合**，而非回填时刻恰好最后一条消息
   * （用户可能已经又发了新回合，回填绝不能污染新回合的时间线）。
   * 找不到归属就不伪造（N4：不冒充全量），静默跳过。
   */
  function backfillTimelineNodeStatus(data: { nodeId: string; status: string; url?: string }) {
    if (!data?.nodeId || !data.status) return
    for (let i = messages.value.length - 1; i >= 0; i -= 1) {
      const m = messages.value[i]
      if (!m || m.role !== 'assistant' || !m.timeline) continue
      const owns =
        m.timeline.parts.some(
          (p) => p.kind === 'artifact' && p.nodeId === data.nodeId,
        ) ||
        m.timeline.pendingNodeMeta?.[data.nodeId] !== undefined
      if (!owns) continue
      applyTimelineEvent(m.timeline, {
        type: 'node_status',
        data: { nodeId: data.nodeId, status: data.status, url: data.url },
      })
      // 回合已收束 ⇒ 摘要 notice 的统计快照过期，随之原地刷新（「已生成 N 个产物」补计）
      refreshTimelineSummary(m.timeline)
      return
    }
  }

  /**
   * 画布快照 → 节点实况注册表（2026-12-31）。由 AgentSideRail.reconcileFromNodes
   * 在每次收到画布快照时调用：只登记结构化字段（node.type / node.data 实况），
   * 供建卡兜底取值链（resolveArtifactNodeMeta）第二段消费。重复调用幂等 upsert。
   * 标题按统一规则解析（title → label → prompt 摘要 → 类型名，见 artifactMeta），
   * 空白标题节点登记为类型默认名（如「音频」），不再留空让下游退化「未命名」。
   */
  function registerCanvasNodeMeta(
    rawNodes: Array<{ id: string; type?: string; data?: Record<string, unknown> | null }>,
  ) {
    for (const n of rawNodes || []) {
      if (!n?.id || typeof n.id !== 'string') continue
      const nodeType = typeof n.type === 'string' && n.type ? n.type : undefined
      canvasNodeMetaById.set(n.id, {
        nodeType,
        title: resolveArtifactNodeTitle(nodeType ?? '', n.data),
      })
    }
  }

  /**
   * 产物卡 meta 纠偏回填（2026-12-31）。归属判定同 backfillTimelineNodeStatus：
   * 从最新往回找「timeline 已持有该 nodeId artifact part」的 assistant 消息；
   * 与画布实况一致时零改动（幂等），查无 part 不伪造（N4）。派发 node_meta_correct
   * 内存事件纠正 nodeType/title —— 存量产物与历史重放建卡的自愈通道。
   */
  function correctTimelineNodeMeta(data: { nodeId: string; nodeType?: string; title?: string }) {
    if (!data?.nodeId) return
    const nodeType =
      typeof data.nodeType === 'string' && data.nodeType ? data.nodeType : undefined
    const title =
      typeof data.title === 'string' && data.title.trim() ? data.title.trim() : undefined
    if (!nodeType && !title) return
    for (let i = messages.value.length - 1; i >= 0; i -= 1) {
      const m = messages.value[i]
      if (!m || m.role !== 'assistant' || !m.timeline) continue
      const part = m.timeline.parts.find(
        (p): p is Extract<TimelinePart, { kind: 'artifact' }> =>
          p.kind === 'artifact' && p.nodeId === data.nodeId,
      )
      if (!part) continue
      const typeDiffers = !!nodeType && part.nodeType !== nodeType
      const titleDiffers = !!title && part.title !== title
      if (!typeDiffers && !titleDiffers) return
      applyTimelineEvent(m.timeline, {
        type: 'node_meta_correct',
        data: {
          nodeId: data.nodeId,
          ...(typeDiffers ? { nodeType: nodeType! } : {}),
          ...(titleDiffers ? { title: title! } : {}),
        },
      })
      return
    }
  }

  function trackTaskUpdate(data: {
    id: string
    status: string
    title?: string
    nodeId?: string
    errorHint?: string
    errorCode?: string
  }) {
    ensureExecutionTrace()
    const last = lastAssistant()
    if (last?.executionTrace) {
      applyTaskUpdate(last.executionTrace, data)
    }
    feedTimeline({ type: 'task_update', data })
  }

  function trackStep(data: Parameters<typeof applyStep>[1]) {
    ensureExecutionTrace()
    const last = lastAssistant()
    if (last?.executionTrace) applyStep(last.executionTrace, data)
    feedTimeline({ type: 'step', data })
  }

  function trackPhaseHint(data: { phase?: string; label: string }) {
    ensureExecutionTrace()
    const last = lastAssistant()
    if (last?.executionTrace) applyPhaseHint(last.executionTrace, data)
    feedTimeline({ type: 'phase_hint', data })
  }

  function trackStructuredError(data: Parameters<typeof applyStructuredError>[1]) {
    ensureExecutionTrace()
    const last = lastAssistant()
    if (last?.executionTrace) applyStructuredError(last.executionTrace, data)
    feedTimeline({ type: 'error', data })
  }

  /** L1-B：上游重试瞬时态（recovery{reason:'llm_retry'}）——只进内存时间线，不落 trace / 账本。 */
  function trackLlmRetry(data: {
    reason: 'llm_retry'
    attempt?: number
    maxAttempts?: number
    delayMs?: number
  }) {
    feedTimeline({ type: 'llm_retry', data })
  }

  function trackThinking(data: { status: string; summary?: string }) {
    ensureExecutionTrace()
    const last = lastAssistant()
    if (last?.executionTrace) applyThinking(last.executionTrace, data)
    feedTimeline({ type: 'thinking', data })
  }

  /** P1：turn_usage 事件落 trace（摘要行数据源），沿 thinking 同款接线。
   * cost：渠道配了 pricing 时服务端折叠的 usage.cost 总额（可选透传）。
   * estimatedCredits：Q2 服务端预估积分（MarginPolicy+FX 折算，纯展示）；回合结束清实时态。
   * P2 T5：cacheReadTokens/cacheWriteTokens 三列分开透传（旧事件无字段 → 键不出现）。 */
  function trackTurnUsage(data: {
    inputTokens: number
    outputTokens: number
    cacheReadTokens?: number
    cacheWriteTokens?: number
    cost?: number
    estimatedCredits?: number
  }) {
    ensureExecutionTrace()
    const last = lastAssistant()
    if (last?.executionTrace) applyTurnUsage(last.executionTrace, data)
    feedTimeline({ type: 'turn_usage', data })
    liveEstimatedCredits.value = null
  }

  /** P2 T7：turn_settled 事件落 trace（settled 态摘要行/状态行数据源），沿 turn_usage 同款接线。
   * live 通道同时触发余额刷新（auth.refreshPoints 现成方法，内部吞错——计费展示绝不打断回合）。
   * settled 数据随既有 executionEvents 重放通道持久化（重放由 loadHistory 消费）。
   * 2026-11-03：同 feed 进时间线（timeline.settled）——回合摘要行「共消耗 N 积分 · 模型名」
   * 数据源；model 由服务端 turn_settled 事件下发（同回合冻结的 billingModelKey）。 */
  function trackTurnSettled(data: {
    holdId: string
    credits?: number
    breakdown?: { in: number; cache: number; out: number }
    ruleVersion?: string
    model?: string
    degraded?: boolean
    released?: boolean
  }) {
    ensureExecutionTrace()
    // 设计意图缺口补位：回合结算权威值到达即清掉流式预估态，杜绝「预估」残留为最终数字。
    liveEstimatedCredits.value = null
    const last = lastAssistant()
    if (last?.executionTrace) applyTurnSettled(last.executionTrace, data)
    feedTimeline({ type: 'turn_settled', data })
    void useAuthStore().refreshPoints()
  }

  /**
   * Epic 1（2026-11-03）：接收服务端经 SSE 下发的 `credit_tx` 帧，作为本会话
   * 积分口径的**单一入口**（文本/生成/退款同路径，根治「生成费漏显 + 与 turn_settled 双计」）。
   * - 按 `txId` 全局幂等（断线重连重放不重复计入，C5）；
   * - 有符号累计（`amount`：扣费为负、退款为正）；
   * - `balanceAfter` 即权威余额，直接驱动 `auth.setPoints`（Epic 2 余额事件化预备，C2）。
   * Epic 4（2026-11-04）：`opts.restore` 用于历史回放（跨会话聚合卡还原）——只累计
   * **不驱动余额**：历史行的 balanceAfter 是「该行时刻」的快照，非全局最新值，
   * 逐行 setPoints 会把余额拉回旧值；还原后由调用方 `refreshPoints()` 同步权威余额。
   */
  function trackCreditTx(data: CreditTxEvent['data'], opts?: { restore?: boolean }) {
    if (seenTxIds.has(data.txId)) return
    seenTxIds.add(data.txId)
    creditTxSeen.value = true
    creditTxSpend.value += data.amount
    // 按 category 累计（绝对值）；退款回减，避免「生成费」虚高
    const abs = Math.abs(data.amount)
    const base = creditTxByCategory[data.category] ?? 0
    creditTxByCategory[data.category] = data.kind === 'refund' ? base - abs : base + abs
    // §14.4 卡片对账：按 generationId 记录有符号净额（历史回放 restore 同样写入，
    // 重开对话后卡片仍能翻转实耗态）；显示侧由 generationSettledCredit 判净额<0。
    recordGenerationSettledCredit(data.generationId, data.amount)
    if (opts?.restore) return
    // Epic 5 Task 11：漂移检测——余额降幅 > 本笔会话扣费 ⇒ 差额来自其他会话。
    // 只统计消耗方向（退款/充值令余额上升，不构成「凭空变少」的误判来源）。
    const auth = useAuthStore()
    const prevBalance = auth.user?.points
    if (
      typeof data.balanceAfter === 'number' &&
      Number.isFinite(data.balanceAfter) &&
      typeof prevBalance === 'number' &&
      Number.isFinite(prevBalance)
    ) {
      const balanceDrop = prevBalance - data.balanceAfter
      const sessionCharge = data.kind === 'refund' ? 0 : Math.max(0, -data.amount)
      if (balanceDrop > sessionCharge && data.sessionId !== undefined) {
        crossSessionSpend.value += balanceDrop - sessionCharge
      }
    }
    if (typeof data.balanceAfter === 'number' && Number.isFinite(data.balanceAfter)) {
      auth.setPoints(data.balanceAfter)
    }
  }

  /** Q2：usage_delta（transient 实时预估快照）→ 状态行 running 段「预估 -N积分」。
   * 只更新 live 态，不进时间线（重放走 turn_usage.estimatedCredits）。 */
  function trackUsageDelta(data: { inputTokens?: number; outputTokens?: number; estimatedCredits?: number }) {
    if (typeof data.estimatedCredits === 'number' && Number.isFinite(data.estimatedCredits)) {
      liveEstimatedCredits.value = data.estimatedCredits
    }
  }

  function trackExplore(data: Parameters<typeof applyExplore>[1]) {
    ensureExecutionTrace()
    const last = lastAssistant()
    if (last?.executionTrace) applyExplore(last.executionTrace, data)
    feedTimeline({ type: 'explore', data })
  }

  /**
   * P1：waiting_user → 时间线 warn notice（设计 §10；D1 定位卡之外的时间线提示）。
   *
   * ADR-0011 T8（2026-10-20）：本事件是**阻塞态**（内核把决策权交回 host，等用户），
   * 与工具产出事件不同类；上游等价物为 `ui_prompt_start` / `ui_prompt_end`
   * （vendor coding-agent `core/extensions/types.ts:745-759`）。渲染落点 2026-11-22
   * 收归为**对话时间线内联 proposal 卡**（唯一决策面）；画布只保留状态摘要，
   * 不再有确认/取消入口。传输名不改（见 turnTimeline.ts 同名事件的注）。
   */
  function trackWaitingUser(data: {
    status?: string
    toolName?: string
    nodeId?: string
    reason?: string
    callId?: string
    title?: string
    timeoutMs?: number
    /**
     * 2026-11-30 生产实证（MCP 连接器 P0，#1045）：任何携带题面的等待（mcp_connector_write
     * 确认等）经 waiting_user 下发 questions，原样透传给时间线层——turnTimeline 据此
     * 建可交互 question part（与 ask_user 同通道）。此前组件消费点丢弃该字段
     * ⇒ reducer 收不到 ⇒ 确认卡不渲染 ⇒ 120s 超时 denied。
     */
    questions?: Array<{
      id: string
      question: string
      options: { label: string; value: string }[]
      multiSelect?: boolean
    }>
  }) {
    // T4 打点：propose 等待开始（幂等键 callId；时长由 part.startedAt 承载）。
    if (data.status === 'waiting' && data.toolName === 'propose_generation' && data.callId) {
      reportWaitStarted('proposal', data.callId, {
        nodeId: data.nodeId ?? null,
        timeoutMs: data.timeoutMs ?? null,
      })
    }
    feedTimeline({ type: 'waiting_user', data })
  }

  /** 根治规格（2026-10-28）：ask_user 题面收敛进时间线单一真相（取代组件级 pendingAskUser ref）。 */
  function trackAskUser(data: {
    callId?: string
    title?: string
    questions: Array<{
      id: string
      question: string
      options: { label: string; value: string }[]
      multiSelect?: boolean
      allowOther?: boolean
      plan?: { summary: string; explanation?: string; steps: { content: string; activeForm?: string }[]; assumptions?: string[]; scope?: { inScope: string[]; outOfScope: string[] } }
    }>
  }) {
    // T4 打点：ask 等待开始（幂等键 callId）。
    if (data.callId) reportWaitStarted('question', data.callId)
    feedTimeline({ type: 'ask_user', data })
  }

  /** P1-2（spec 2026-11-11 D4）：plan_proposed 一等方案事件 → 时间线 plan part。
   * live 与 executionEvents 重放（AgentSideRail.handleEvent 统一分发）同源。 */
  function trackPlanProposed(data: {
    callId?: string
    summary: string
    explanation?: string
    steps: Array<{ content: string; activeForm?: string }>
  }) {
    feedTimeline({ type: 'plan_proposed', data })
  }

  /**
   * 根治规格（2026-10-28）：提交/取消后把匹配的 question part 翻终态（answered/declined），
   * 或 POST 失败时回滚到 `pending_answer`（乐观置位防双击双发）。
   * 与 proposal 的 resolved 同构——等待态出口全部从 part 状态流转，无并行组件 ref。
   */
  function resolveQuestionPart(callId: string, status: 'answered' | 'declined' | 'pending_answer') {
    for (const m of messages.value) {
      if (m.role !== 'assistant' || !m.timeline) continue
      const p = m.timeline.parts.find(
        (part): part is Extract<TimelinePart, { kind: 'question' }> =>
          part.kind === 'question' && part.callId === callId,
      )
      if (p) {
        // T4 打点：翻终态上报等待时长（回滚到 pending_answer 不算终态，不打点）。
        if (status !== 'pending_answer') {
          reportWaitResolved(
            'question',
            callId,
            status === 'answered' ? 'answered' : 'skipped',
            p.startedAt,
          )
        }
        p.status = status
        break
      }
    }
  }

  /**
   * canvas_action 事件落点（2026-10-01 修）：只记 trace；上屏改为 SideRail 流内
   * 即时 emit('canvasActions') 直达 CanvasPage —— 旧 pendingActions 积压到流结束
   * 才 flush，阻塞 propose 等待期节点永不上屏（PR #87 伴生回归的根因之一）。
   * 重复投递由 #91 的 add_node 按 id upsert 幂等保底。
   */
  function addCanvasAction(action: CanvasAction) {
    trackCanvasAction(action)
  }

  function finishStreaming() {
    const last = lastAssistant()
    if (last?.executionTrace) {
      finalizeExecutionTrace(last.executionTrace)
    }
    if (last?.timeline) {
      finalizeTurnTimeline(last.timeline)
    }
    if (last) last.streaming = false
    isStreaming.value = false
    // 回合结束同样无「恢复中」（P2：瞬时态不跨回合残留）
    recovering.value = false
    // TURN-IDENTITY PR3：发言被拒的瞬时态也不跨回合残留
    turnRefusal.value = null
    turnRefusalDetail.value = null
  }


  /** P2：recovery 事件落点——置位/清位「会话恢复中」（清位由组件层在真实进度事件里调用）。 */
  function setRecovering(next: boolean) {
    recovering.value = next
  }

  /** 入参放宽到 `string | null`，理由同 parseMessageMetadata：函数体 `if (!raw)` 早就能处理。 */
  function parseAttachments(raw: string | null | undefined): SidebarAttachment[] | undefined {
    if (!raw) return undefined
    try {
      const parsed = JSON.parse(raw)
      return Array.isArray(parsed) ? validateSidebarAttachments(parsed) : undefined
    } catch {
      return undefined
    }
  }

  function parseLinkedOutputs(raw: string | undefined | null): LinkedCanvasOutput[] | undefined {
    if (!raw) return undefined
    try {
      const parsed = JSON.parse(raw)
      if (!Array.isArray(parsed)) return undefined
      const outputs: LinkedCanvasOutput[] = []
      for (const item of parsed) {
        const result = LinkedCanvasOutputSchema.safeParse(item)
        if (result.success) outputs.push(result.data)
      }
      return outputs.length > 0 ? outputs : undefined
    } catch {
      return undefined
    }
  }

  /**
   * 入参放宽到 `string | null`。
   *
   * 函数体首行是 `if (!raw) return undefined`，运行时**早就正确处理 null**
   * （`!null === true`），只是签名没跟上 persisted 行的真实形状。
   * 声明窄类型 ⇒ Omit 修好调用侧之后立刻在这里报TS2345，
   * 等于「类型终于说对话了，把藏着的第二处脱节顶出来」。
   */
  function parseMessageMetadata(raw: string | null | undefined): AgentMessageMetadata | undefined {
    if (!raw) return undefined
    try {
      return JSON.parse(raw) as AgentMessageMetadata
    } catch {
      return undefined
    }
  }

  function restoreExecutionTrace(meta: AgentMessageMetadata | undefined): ExecutionTraceState | undefined {
    const raw = meta?.executionTrace as ExecutionTraceState | undefined
    if (!raw?.steps?.length) return undefined
    return {
      steps: raw.steps,
      collapsed: raw.collapsed ?? true,
      turnStartedAt: raw.turnStartedAt ?? Date.now(),
      turnEndedAt: raw.turnEndedAt,
      totalMs: raw.totalMs,
      usage: raw.usage,
      settled: raw.settled,
    }
  }

  /**
   * 入参类型是 `PersistedAgentMessage` 而非 `AgentChatMessage`：
   * 函数体第一行就 `m as PersistedAgentMessage` 解构 `metadata`，而 persisted 行
   * 的 `metadata` 来自后端 JSON 字段，**可能为 null**（shared 的 `AgentChatMessage`
   * 声明的是 `metadata?: string`，两者对不上）。
   * ⚠️ 声明窄类型会让调用方（svgCardReplay 测试等）被迫绕开 shared 另写局部结构，
   * 却在传参处仍报 TS2322（vitest 走 esbuild 不查类型 ⇒ 本地绿、CI `vue-tsc` 红）。
   * 签名对齐真实契约，函数体那句断言才可以删。
   */
  function loadHistory(history: PersistedAgentMessage[]) {
    // P2 T7：重放通道含 turn_settled 回合 → 余额刷新一次（live 通道在 trackTurnSettled 触发；
    // 此处兜页面刷新/历史加载后 AccountPointsPill 与最近一次结算不同步的场景）。
    const historyHasSettled = history.some((persisted) =>
      parseMessageMetadata(persisted.metadata)?.executionEvents?.some((e) => e?.type === 'turn_settled'),
    )
    // P4-T3（M1 投影重建，spec 2026-10-21 §8 mergeHistoryAndLive）：
    // 历史**权威但不独占**——本地乐观气泡（刚 push、服务端行还没进本批快照）不得被吞。
    // 去重/覆盖判据（按确定性从强到弱）：
    //   a. id 命中 ⇒ 服务端行已覆盖本地行（对账回填形态）；
    //   b. user 行同 content 且 createdAt 距 localCreatedAt ≤60s ⇒ 同一条发言，本地让位
    //      （clientId 未贯通的过渡口径，plan §刻意不做；窗防「连发两句『继续』」误杀）；
    //   c. 本地 streaming assistant 气泡：历史出现 createdAt ≥ 其起点的 assistant 权威行
    //      ⇒ finalizeTurn 已落库、本气泡是重连陈旧残留，让位；否则保留（live 权威，
    //      服务端在收尾前不会有 assistant 行，正常流式中不误删）。
    const historyIds = new Set(history.map((p) => p.id))
    const kept: AgentStreamMessage[] = []
    for (const m of messages.value) {
      if (historyIds.has(m.id)) continue
      if (m.role === 'user' && typeof m.localCreatedAt === 'number') {
        const covered = history.some(
          (p) =>
            p.role === 'user' &&
            p.content === m.content &&
            Math.abs(Date.parse(p.createdAt) - m.localCreatedAt!) <= 60_000,
        )
        if (covered) continue
      }
      if (m.role === 'assistant' && m.streaming && typeof m.localCreatedAt === 'number') {
        const superseded = history.some(
          (p) => p.role === 'assistant' && Date.parse(p.createdAt) >= m.localCreatedAt!,
        )
        if (superseded) continue
      }
      kept.push(m)
    }
    messages.value = [...history.map(mapPersistedToMessage), ...kept]
    if (historyHasSettled) void useAuthStore().refreshPoints()
  }

  /**
   * persisted 原始行 → 视图消息的统一映射器（H1-a 修复轮抽出）：
   * `loadHistory`（首载整体重建）与 `prependHistory`（翻页只补头部）共用，
   * 保证两条入口产出的消息同形（executionTrace/timeline/presentation 重放一致）。
   * ⚠️ 视图消息**不可回灌**本映射器：映射会把 metadata 字符串解析成结构化字段后丢弃原值，
   * 回灌即丢任务卡/时间线——这正是审查 Important-1 禁止整体重建的部分原因。
   */
  function mapPersistedToMessage(persisted: PersistedAgentMessage) {
    const meta = parseMessageMetadata(persisted.metadata)
    let executionTrace = restoreExecutionTrace(meta)
    if (!executionTrace && meta?.executionEvents?.length) {
      executionTrace = replayExecutionTraceEvents(meta.executionEvents)
    }
    // P1（agent-turn-timeline-design §5-P1 双源接入·历史）：flag 开启时由有序
    // executionEvents 重放出 TurnTimeline；bodyText 取自 persisted.content（历史无
    // text_delta，用正文补一个 done 文本块，避免时间线缺正文）。flag 关闭时不构建。
    let timeline: TurnTimeline | undefined
    if (meta?.executionEvents?.length) {
      // TURN-IDENTITY PR3：`partial` 是服务端判定的「账本不完整」（本流没捕获到
      // run 起点）⇒ 重放时置顶一条缺口标注，不让残缺过程冒充完整过程。
      // D2（multi-device Task 2）：`truncated` 是「尾部未捕获」（本流没等到 agent_end，
      // pi 侧那轮仍在跑）⇒ 方向与 partial 相反，**分别**标注，不混用。
      timeline = replayTimelineEvents(meta.executionEvents, persisted.content, {
        partial: meta.partial === true,
        truncated: meta.truncated === true,
        // 跨回合 propose 修复：重放建卡同样查不到先前回合的 pendingNodeMeta，
        // 透传画布实况取值器兜底（注册表由 reconcileFromNodes 快照通道喂入）。
        nodeMetaLookup,
      })
    }
    // svg_card 刷新恢复（spec §4.6 第 3 跳）：卡片随 canvas_command 落在
    // metadata.executionEvents 里（服务端 buildTurnMetadata 不写 metadata.presentation），
    // 刷新后从这里重放出与实时路径同形的 envelope，交给与 setPresentation 同一个挂载点。
    //
    // ⚠️ 与 trace 分支的 `!executionTrace &&` 门不同：这里**无条件**重放。
    // 那道门是「executionTrace 快照优先、事件序列兜底」，而 presentation 只有
    // 事件序列这一条来源（无快照可优先）；加门会让「带 trace 快照的老消息丢卡片」。
    // 重放是纯函数、不碰 store，同 tick 内完成，无时序竞态。
    //
    // role 门与 `setPresentation` 对齐（那条只写最后一条 assistant 消息）：
    // 卡片是助手轮次的产出，挂在 user 消息上没有对应语义。
    // ⚠️ **A 方案优先级（2026-07）**：node_graph 优先、svg_card 降级。
    // 双写期两条载荷都在事件流里（后端 presentResultDual），
    // `??` 的左偏决定了"有 node_graph 就用它，没有才回落静态 SVG"。
    // 后端停止发 node_graph 时会自动回落，无需改前端。
    const replayedCard =
      persisted.role === 'assistant' && meta?.executionEvents?.length
        ? (replayNodeGraphPresentation(meta.executionEvents)
          ?? replaySvgCardPresentation(meta.executionEvents))
        : undefined
    const presentation =
      meta?.presentation && typeof meta.presentation === 'object'
        ? (meta.presentation as unknown as AgentPresentationEnvelope)
        : replayedCard
    return {
      id: persisted.id,
      role: persisted.role as 'user' | 'assistant',
      content: persisted.content,
      createdAt: persisted.createdAt,
      // D5（P3）：queued 透传（服务端权威终态优先 + legacy 派生兜底，2026-11-11 起
      // 派生在服务端完成）。role 门：徽标只对 user 行有意义，assistant 行归一 false
      // （DB 列异常也不渲染徽标）。
      queued: persisted.role === 'user' && persisted.queued === true,
      reconciled: persisted.role === 'user' && persisted.reconciled === true,
      attachments: parseAttachments(persisted.attachments),
      linkedOutputs: parseLinkedOutputs(persisted.linkedOutputs),
      canvasActions: parsePersistedToolCalls(persisted.toolCalls),
      executionTrace,
      presentation,
      timeline,
    }
  }

  /**
   * D5（P3）：turn_ack{messageId} 的实时清除（刷新后重连场景）。未知 id 幂等 no-op。
   * 本地直发气泡 queued 未设（实时反馈由 turnRefusal callout 承载）⇒ 天然 no-op。
   */
  function consumeQueued(messageId: string): void {
    if (!messageId) return
    const idx = messages.value.findIndex((m) => m.id === messageId)
    if (idx < 0 || !messages.value[idx]?.queued) return
    const next = [...messages.value]
    next[idx] = { ...next[idx], queued: false }
    messages.value = next
  }

  /**
   * 2026-11-11：`user_utterance_consumed{entryId}` 的实时翻转（「已接住」终态）。
   * 未知 entryId 幂等 no-op（409 隐式插话的本地气泡无 entryId，本就不持 queued 标记
   * ⇒ 天然 no-op；其行面终态由刷新后的历史权威值承载）。幂等：已翻 false 再到不重排。
   */
  function markMessageUtteranceConsumed(entryId: string): void {
    if (!entryId) return
    const idx = messages.value.findIndex((m) => m.entryId === entryId)
    if (idx < 0 || !messages.value[idx]?.queued) return
    const next = [...messages.value]
    next[idx] = { ...next[idx], queued: false }
    messages.value = next
  }

  /** 2026-11-11：`user_utterance_stuck{entryId}` 的滞留终态标记（徽标改显「未接住」）。 */
  function markMessageUtteranceStuck(entryId: string): void {
    if (!entryId) return
    const idx = messages.value.findIndex((m) => m.entryId === entryId)
    if (idx < 0) return
    const next = [...messages.value]
    next[idx] = { ...next[idx], reconciled: true }
    messages.value = next
  }

  /**
   * H1-a 修复轮（审查 Important-1）：向前翻页只把更早行 **prepend 到列表头部**，
   * 不整体重建——会话内新发出、未回写 historyRows 窗口的尾部轮次（含流式进行中的
   * assistant 消息）原样保留；按 id 去重保证重复点击/重叠页幂等。
   * 语义：窗口行（asc）∪ 会话尾部行，天然保持 asc 全序（更早行必然都旧于尾部行）。
   */
  function prependHistory(history: PersistedAgentMessage[]) {
    const known = new Set(messages.value.map((m) => m.id))
    const fresh = history.filter((persisted) => !known.has(persisted.id))
    if (!fresh.length) return
    messages.value = [...fresh.map(mapPersistedToMessage), ...messages.value]
    // P2 T7 同款兜底：更早分页里也可能有 turn_settled 回合。
    const freshHasSettled = fresh.some((persisted) =>
      parseMessageMetadata(persisted.metadata)?.executionEvents?.some((e) => e?.type === 'turn_settled'),
    )
    if (freshHasSettled) void useAuthStore().refreshPoints()
  }

  /**
   * 回合外来信对账（2026-11-03 黄小龙虾复测）：用服务端权威行**采纳**（或追加）一条
   * 回合外简报——与 loadHistory/prependHistory 共用同一 mapPersistedToMessage 映射器，
   * 保证三条入口产出的消息同形（executionTrace/timeline/presentation 重放一致）。
   *
   * - `localId` 命中现有消息（旁听影子气泡）⇒ 原位替换：采纳服务端 id/content/
   *   linkedOutputs（影子 id 是客户端临时 id，不替换则刷新后 id 变化、去重失效）；
   *   persisted.id 已存在（双通道/重放）⇒ 只删影子，绝不出现双气泡。
   * - `localId` 不在列表（增量没到/影子未开）⇒ 追加到尾部（id 去重）。
   *   调用方约定：只在「该行是历史页最后一条」时传入（见 pickTrailingOutOfTurnRow），
   *   追加天然保序。
   */
  function adoptPersistedRow(localId: string | null, persisted: PersistedAgentMessage) {
    const known = messages.value.some((m) => m.id === persisted.id)
    if (localId) {
      const idx = messages.value.findIndex((m) => m.id === localId)
      if (idx >= 0) {
        const next = [...messages.value]
        if (known) next.splice(idx, 1)
        else next[idx] = mapPersistedToMessage(persisted)
        messages.value = next
        return
      }
    }
    if (!known) messages.value = [...messages.value, mapPersistedToMessage(persisted)]
  }

  /** P1 状态行：SSE error 事件 / 请求异常时置位本回合失败态（新回合由 addUserMessage 重置）。 */
  function markTurnError(err: unknown) {
    turnError.value = err
  }

  /** PR1「让 Agent 诊断」：写入预填文案（由画布 provide 的 diagnose 函数调用）。 */
  function requestAgentDiagnose(text: string): void {
    pendingDiagnosticText.value = text
  }

  /** PR1「让 Agent 诊断」：AgentSideRail 消费后清空（一次性，避免重复预填）。 */
  function consumePendingDiagnosticText(): string | null {
    const text = pendingDiagnosticText.value
    pendingDiagnosticText.value = null
    return text
  }

  function clear() {
    messages.value = []
    // 2026-12-31：画布节点实况注册表随会话切换清空（节点 id 由 runtime 按
    // `<类型>-<时间戳>-<序号>` 生成，跨会话碰撞概率虽近零，但不靠运气——
    // 会话边界显式清空，防 lookup 命中他会话同名 id 的陈旧 meta）。
    canvasNodeMetaById.clear()
    // 2026-11-29：isStreaming 是会话级瞬时态，必须与 messages 同生命周期复位。
    // 从仍在流式的旧会话切到新会话时 bootstrapThread/newAgentSession 都会走这里，
    // 若不清标记，新会话首条消息会被 AgentSideRail 误判成「待发插话」而非真发送。
    isStreaming.value = false
    recovering.value = false
    lastTextDeltaAt.value = 0
    turnError.value = null
    turnRefusal.value = null
    turnRefusalDetail.value = null
    // Epic 1（2026-11-03）：新会话重置本会话累计；幂等集 seenTxIds 保留（跨会话不误杀新交易）
    creditTxSpend.value = 0
    creditTxSeen.value = false
    crossSessionSpend.value = 0
    for (const k of Object.keys(creditTxByCategory)) delete creditTxByCategory[k]
  }

  /**
   * W1c（D1=A）：用服务端 `interruption` 摘要刷新最后一条 assistant timeline 的 question part。
   * 收敛到 loadHistory / reconcileLatestAssistant 两个恢复入口（spec §4.2），
   * 只作用于最后一条带 timeline 的 assistant（与 pendingQuestion 查询侧同源）。
   * @returns 是否发生变更。
   */
  function applyInterruptionState(summary: InterruptionSummary | null, now = Date.now()): boolean {
    // 权威卡落点 = 最后一条有 timeline 的 assistant（W1c 现行为）。
    let target: AgentStreamMessage | null = null
    for (let i = messages.value.length - 1; i >= 0; i -= 1) {
      const m = messages.value[i]
      if (m.role === 'assistant' && m.timeline) {
        target = m
        break
      }
    }
    if (!target || !target.timeline) {
      // 刷新恢复缺口（2026-12-06）：waiting 期间 assistant 尚未经 finalizeTurn 落库 ⇒
      // loadHistory 只有 user 行 ⇒ 无带 timeline 的 assistant ⇒ 上面的 target 为 null。
      // 此时服务端 PendingInterruption 表已是权威活门（state.interruption），必须凭它
      // 合成一条承载 question part 的 assistant 消息，否则安全网 reconcile 永远够不到，
      // 120s 窗口内用户看不到确认卡。条件收窄为「live pending」：终态/null 不造占位。
      const isLive = summary?.status === 'pending' && summary.expiresAt > now
      if (!isLive || !summary) return false
      const callId = summary.callId
      if (!callId) return false
      // 单门语义：全列任意消息已持有同 callId 的 question part ⇒ 只校正不新建
      for (const m of messages.value) {
        if (!m.timeline) continue
        if (m.timeline.parts.some(
          (p) => p.kind === 'question' && p.callId === callId,
        )) {
          return reconcileTimelineInterruption(m.timeline, summary, now)
        }
      }
      const tl = createTurnTimeline()
      messages.value.push({
        id: `restore:${callId}`,
        role: 'assistant',
        content: '',
        streaming: false,
        timeline: tl,
      } as unknown as AgentStreamMessage)
      return reconcileTimelineInterruption(tl, summary, now)
    }
    let changed = reconcileTimelineInterruption(target.timeline, summary, now)
    // 跨消息单门（W1c-R2）：断流/恢复后同一轮可能并存两条 assistant 消息
    // （loadHistory 对 finalized 本地气泡不让位），旧消息里的活卡此前无人翻牌
    // ⇒ 生产实证双卡同屏、各可点击。权威卡只认 target，其余消息零活卡。
    for (const m of messages.value) {
      if (m === target || m.role !== 'assistant' || !m.timeline) continue
      if (retireStaleQuestionParts(m.timeline, summary)) changed = true
    }
    return changed
  }

  return {
    messages,
    isStreaming,
    liveEstimatedCredits,
    sessionConsumedCredits,
    creditSplit,
    crossSessionSpend,
    pendingProposal,
    pendingQuestion,
    recovering,
    lastTextDeltaAt,
    turnError,
    turnRefusal,
    turnRefusalDetail,
    setTurnRefusal,
    consumeQueued,
    markMessageUtteranceConsumed,
    markMessageUtteranceStuck,
    setRecovering,
    trackLlmRetry,
    addUserMessage,
    insertUserMessageBeforeAssistant,
    confirmSelectionBinding,
    startAssistantMessage,
    setPresentation,
    appendTurnNotice,
    appendText,
    replaceAssistantText,
    beginToolCall,
    endToolCall,
    // D1：turn_interrupted 的直接喂入口（SideRail handleEvent 消费 SSE 事件）。
    // 其余事件走各 trackX 包装，本事件无附加副作用，直接暴露 typed 漏斗即可。
    feedTimeline,
    trackNodeStatus,
    trackGenerationProgress,
    backfillTimelineNodeStatus,
    registerCanvasNodeMeta,
    correctTimelineNodeMeta,
    trackTaskUpdate,
    trackStep,
    trackPhaseHint,
    trackStructuredError,
    trackThinking,
    trackExplore,
    addCanvasAction,
    markTurnError,
    pendingDiagnosticText,
    requestAgentDiagnose,
    consumePendingDiagnosticText,
    trackTurnUsage,
    trackTurnSettled,
    trackCreditTx,
    trackUsageDelta,
    trackWaitingUser,
    trackAskUser,
    trackPlanProposed,
    resolveQuestionPart,
    finishStreaming,
    loadHistory,
    adoptPersistedRow,
    prependHistory,
    applyInterruptionState,
    clear,
  }
})
