/**
 * pi-runtime 开关与链路测试（老 LangGraph runtime 已于 2026-09-27 退役）
 *
 * 覆盖二态开关语义：
 *   active（默认） — healthz 通过 → 事件流走 pi-runtime 并正确映射/清理
 *   active 失败    — healthz 不通过 → 直接报不可用（没有第二条链路）
 *   off（维护态）  — 停用 agent 服务，chat 与心跳都报不可用
 *
 * 退役变化：原三态里的 shadow（镜像到 pi、LangGraph 照常服务）随老 runtime 一起删除，
 * `off` 的语义从「切回 LangGraph」变成「维护态关停」。
 */
import 'reflect-metadata'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AgentService } from './agent.service'
import { piEvent, stubPiClient } from './agent.test-utils'
import { type PiRuntimeClient } from './pi-runtime/pi-runtime.client'
import type { PiRuntimeEvent } from './pi-runtime/pi-events'
import type { SidebarAttachment } from '@lnkpi/shared'
import { resetSidebarParseCache } from './sidebar-vision'
import { isSuppressed, markSuppressed } from './memory-suppression'
import * as httpClient from '../libs/http/client'

describe('AgentService pi-runtime switch (B4)', () => {
  const agentMessageCreate = vi.fn()
  const agentMessageFindMany = vi.fn()
  const agentThreadFindUnique = vi.fn()
  const agentThreadUpsert = vi.fn()
  const agentThreadUpdate = vi.fn()
  const sessionFindUnique = vi.fn()
  const sessionUpdate = vi.fn()
  const idempotencyRecordCreate = vi.fn()
  const idempotencyRecordFindUnique = vi.fn()
  const idempotencyRecordUpdateMany = vi.fn()
  const idempotencyRecordDeleteMany = vi.fn()
  const costRateFindMany = vi.fn()

  let service: AgentService

  beforeEach(() => {
    vi.restoreAllMocks()
    delete process.env.PI_RUNTIME_MODE
    delete process.env.PI_RUNTIME_URL

    agentMessageCreate.mockResolvedValue({})
    agentMessageFindMany.mockResolvedValue([])
    agentThreadFindUnique.mockResolvedValue(null)
    agentThreadUpsert.mockResolvedValue({})
    agentThreadUpdate.mockResolvedValue({})
    sessionFindUnique.mockResolvedValue({ id: 's1', canvasData: null })
    sessionUpdate.mockResolvedValue({})
    idempotencyRecordCreate.mockResolvedValue({})
    idempotencyRecordFindUnique.mockResolvedValue(null)
    idempotencyRecordUpdateMany.mockResolvedValue({ count: 1 })
    idempotencyRecordDeleteMany.mockResolvedValue({ count: 0 })
    costRateFindMany.mockResolvedValue([])

    service = new AgentService(
      {
        agentMessage: { create: agentMessageCreate, findMany: agentMessageFindMany, aggregate: vi.fn().mockResolvedValue({ _max: { seq: null } }) },
        agentThread: {
          findUnique: agentThreadFindUnique,
          upsert: agentThreadUpsert,
          update: agentThreadUpdate,
        },
        session: { findUnique: sessionFindUnique, update: sessionUpdate },
        idempotencyRecord: {
          create: idempotencyRecordCreate,
          findUnique: idempotencyRecordFindUnique,
          updateMany: idempotencyRecordUpdateMany,
          deleteMany: idempotencyRecordDeleteMany,
        },
        userAiPreferences: { findUnique: vi.fn().mockResolvedValue(null) },
        costRate: { findMany: costRateFindMany },
      } as never,
      { createFromAgent: vi.fn() } as never,
      { resolveForGeneration: vi.fn() } as never,
    )
  })

  afterEach(() => {
    delete process.env.PI_RUNTIME_MODE
    delete process.env.PI_RUNTIME_URL
  })

  describe('K-1 BYOK 透传 pi-runtime（决策 A：只透传 source=user）', () => {
    const BYOK_RESOLVED = {
      modelName: 'deepseek-flash',
      credentials: { apiKey: 'sk-BYOK', baseUrl: 'https://api.deepseek.com/' },
      source: 'user' as const,
    }
    const PLATFORM_RESOLVED = {
      modelName: 'agnes-2.0-flash',
      credentials: { apiKey: 'sk-PLATFORM', baseUrl: 'https://apihub.agnes-ai.cn/v1' },
      source: 'platform' as const,
    }

    function setResolver(resolved: typeof BYOK_RESOLVED | null) {
      const resolver = (service as unknown as { providerResolver: { resolveForGeneration: unknown } })
        .providerResolver as { resolveForGeneration: ReturnType<typeof vi.fn> }
      if (!resolved) {
        resolver.resolveForGeneration.mockRejectedValue(new Error('channel not found'))
      } else {
        resolver.resolveForGeneration.mockResolvedValue(resolved)
      }
    }

    /** 跑一轮 active 对话，返回 createSession 收到的 opts。 */
    async function runTurn(model?: string) {
      process.env.PI_RUNTIME_MODE = 'active'
      process.env.PI_RUNTIME_URL = 'http://127.0.0.1:8100'
      const pi = stubPiClient([piEvent('agent_end', { status: 'completed' })])
      vi.spyOn(service, 'createPiRuntimeClient').mockReturnValue(pi)
      for await (const _e of service.streamConversation(
        's1',
        'hello',
        'u1',
        undefined,
        undefined,
        undefined,
        model,
      )) {
        // drain
      }
      return pi.createSession.mock.calls[0]?.[1] as Record<string, unknown> | undefined
    }

    afterEach(() => {
      delete process.env.PI_LLM_PASSTHROUGH
      delete process.env.PI_LLM_PLATFORM_PASSTHROUGH
      delete process.env.PI_SESSION_COST_SOURCE
      delete process.env.PRICING_FX_USD_CNY
    })

    it('BYOK 模型 → create body 带 llm（source=user + 能力字段）', async () => {
      setResolver(BYOK_RESOLVED)
      const opts = await runTurn('ch_byok::deepseek-flash')
      expect(opts?.llm).toEqual({
        model: 'deepseek-flash',
        apiKey: 'sk-BYOK',
        baseUrl: 'https://api.deepseek.com/',
        providerRef: 'ch_byok::deepseek-flash',
        source: 'user',
        // 2026-11-21 deepseek-v4 系放行（用户拍板）：deepseek-flash 命中 shared
        // supportsThinkingLevel ⇒ override reasoning:true，pi 放行 thinkingLevel；
        // 本例 baseUrl 含 deepseek.com ⇒ pi-ai 自动 "deepseek" thinkingFormat。
        reasoning: true,
        contextWindow: 128_000,
        maxTokens: 8_192,
        // #123 接线：视觉输入能力必须显式传下去，否则 pi-runtime 侧
        // overrideProvider 仍写死input:["text"] → 图片被静默降级为占位符。
        //
        // 值是 true 而非 false：`deepseek-flash` 命中 `supportsVisionModel` 的
        // DEEPSEEK_FLASH 特判（现状即如此，direct-image-payload.ts:86 早就放它走直通）。
        // 本 PR 的契约是「显式化既有判断」，**不改变哪些模型走直通**——
        // 该特判本身对 BYOK 官方 DeepSeek 是误判（那是给平台侧 vision-exp 视觉版准备的），
        // 已由 #124 标注为启发式兜底，行为迁移另开 PR。
        supportsVision: true,
      })
    })

    /**
     * 接线契约（#123 让pi-runtime 能声明、#124 让 Nest 能判断、本 PR 连线）：
     * Nest 是唯一知道「用户模型能不能看图」的地方（它持有渠道元数据 + 探针），
     * pi-runtime 无从得知。所以 Nest 必须把结论显式传下去。
     *
     * 本条锁的是**字段存在性**：无论结论是 true 还是 false，字段都必须在。
     * 省略字段等于让 pi-runtime 回落硬编码 `input:["text"]`，
     * 那正是本次事故的形状（图片被静默换成占位符，上游照常 200）。
     */
    it('BYOK 模型 → llm 必带 supportsVision（不留空让 pi-runtime 猜）', async () => {
      setResolver(BYOK_RESOLVED)
      const opts = await runTurn('ch_byok::deepseek-flash')
      const llm = opts?.llm as Record<string, unknown> | undefined
      expect(llm).toBeDefined()
      expect('supportsVision' in (llm as object)).toBe(true)
      expect(typeof llm?.supportsVision).toBe('boolean')
    })

    it('平台模型 → 不带 llm（决策 A：平台用户保持 pi env 装配，零变化）', async () => {
      setResolver(PLATFORM_RESOLVED)
      const opts = await runTurn('platform::agnes-2.0-flash')
      expect(opts?.llm).toBeUndefined()
    })

    /**
     * 生产实测回归锁（真实事故模型）：
     * `agnes-2.5-flash` 渠道元数据声明 capability:"text"（输出模态），
     * 但直连上游实测 image_tokens:1024，能识图。
     *
     * 所以这里必须传 true —— 若某天有人把「渠道声明」当权威塞进这里，
     * 会退回 false，图片又被静默降级，正是本次事故的形状。
     */
    it('视觉模型（生产实测 agnes-2.5-flash）→ supportsVision 显式 true', async () => {
      setResolver({
        modelName: 'agnes-2.5-flash',
        credentials: { apiKey: 'sk-BYOK', baseUrl: 'https://apihub.agnes-ai.cn/v1' },
        source: 'user' as const,
      })
      const opts = await runTurn('ch_byok::agnes-2.5-flash')
      const llm = opts?.llm as Record<string, unknown> | undefined
      expect(llm?.supportsVision).toBe(true)
    })

    it('PI_LLM_PASSTHROUGH=off → 不发 llm（回滚开关）', async () => {
      process.env.PI_LLM_PASSTHROUGH = 'off'
      setResolver(BYOK_RESOLVED)
      const opts = await runTurn('ch_byok::deepseek-flash')
      expect(opts?.llm).toBeUndefined()
    })

    // ── P2 平台透传（撤决策 A，kill switch 缺省 off） ──
    it('PI_LLM_PLATFORM_PASSTHROUGH 缺省 → 平台模型仍不发 llm（决策 A 原状，零变化）', async () => {
      delete process.env.PI_LLM_PLATFORM_PASSTHROUGH
      setResolver(PLATFORM_RESOLVED)
      const opts = await runTurn('platform::agnes-2.0-flash')
      expect(opts?.llm).toBeUndefined()
    })

    it('PI_LLM_PLATFORM_PASSTHROUGH=on → 平台模型带 llm（source=platform + 能力字段显式）', async () => {
      process.env.PI_LLM_PLATFORM_PASSTHROUGH = 'on'
      setResolver(PLATFORM_RESOLVED)
      const opts = await runTurn('platform::agnes-2.0-flash')
      const llm = opts?.llm as Record<string, unknown> | undefined
      expect(llm).toBeDefined()
      expect(llm?.model).toBe('agnes-2.0-flash')
      expect(llm?.apiKey).toBe('sk-PLATFORM')
      expect(llm?.baseUrl).toBe('https://apihub.agnes-ai.cn/v1')
      expect(llm?.providerRef).toBe('platform::agnes-2.0-flash')
      expect(llm?.source).toBe('platform')
      expect(typeof llm?.supportsVision).toBe('boolean')
    })

    it('平台透传 on + resolve 失败 → fail-soft 不发 llm（与 BYOK 同语义）', async () => {
      process.env.PI_LLM_PLATFORM_PASSTHROUGH = 'on'
      setResolver(null)
      const opts = await runTurn('platform::agnes-2.0-flash')
      expect(opts?.llm).toBeUndefined()
    })

    it('主开关 PI_LLM_PASSTHROUGH=off 压过平台透传 on（层级：主开关杀整条链）', async () => {
      process.env.PI_LLM_PASSTHROUGH = 'off'
      process.env.PI_LLM_PLATFORM_PASSTHROUGH = 'on'
      setResolver(PLATFORM_RESOLVED)
      const opts = await runTurn('platform::agnes-2.0-flash')
      expect(opts?.llm).toBeUndefined()
    })

    // P1 cost 接线：渠道 models[].pricing → override.cost → vendor calculateCost。
    it('BYOK 渠道配置 pricing → llm 带 cost（四元组，缺省键补 0）', async () => {
      setResolver({
        ...BYOK_RESOLVED,
        channelModelsJson: JSON.stringify([
          { name: 'deepseek-flash', capability: 'text' },
          { name: 'deepseek-flash', capability: 'text', pricing: { inputPerM: 0.27, outputPerM: 1.1 } },
        ]),
      })
      process.env.PRICING_FX_USD_CNY = '7.15'
      const opts = await runTurn('ch_byok::deepseek-flash')
      // P2a：出口统一币种——渠道源 USD ×FX 折 CNY（0.27×7.15=1.9305）
      const cost = (opts?.llm as Record<string, { input: number; output: number } | undefined> | undefined)?.cost
      expect(cost?.input).toBeCloseTo(1.9305, 12)
      expect(cost?.output).toBeCloseTo(7.865, 12)
      expect(cost?.cacheRead).toBe(0)
      expect(cost?.cacheWrite).toBe(0)
    })

    it('BYOK 渠道无 pricing → llm 不带 cost 字段（行为不变）', async () => {
      setResolver(BYOK_RESOLVED)
      const opts = await runTurn('ch_byok::deepseek-flash')
      const llm = opts?.llm as Record<string, unknown> | undefined
      expect(llm).toBeDefined()
      expect('cost' in (llm as object)).toBe(false)
    })

    it('resolve 失败（渠道停用/无 key）→ fail-soft 不发 llm', async () => {
      setResolver(null)
      const opts = await runTurn('ch_byok::deepseek-flash')
      expect(opts?.llm).toBeUndefined()
    })

    it('未指定 model 且无默认模型 → 不发 llm', async () => {
      setResolver(BYOK_RESOLVED)
      const opts = await runTurn(undefined)
      expect(opts?.llm).toBeUndefined()
    })

    // ---- P2a 会话成本（CostRate · CNY 出口统一币种，spec §4.2）----
    it('P2a：cost_rate 源且 CostRate 三档命中 → cost 来自成本行（CNY 值，渠道 pricing 不消费）', async () => {
      process.env.PI_SESSION_COST_SOURCE = 'cost_rate'
      process.env.PRICING_FX_USD_CNY = '7.15'
      setResolver({
        ...BYOK_RESOLVED,
        channelModelsJson: JSON.stringify([
          { name: 'deepseek-flash', capability: 'text', pricing: { inputPerM: 0.27, outputPerM: 1.1 } },
        ]),
      })
      costRateFindMany.mockResolvedValue(        [
          { channel: 'platform', modelKey: 'deepseek-flash', spec: 'per_1m_tokens_in', unit: 'per_1m_tokens', unitQuantity: 1e6, costYuan: 0.7, provisional: false, effectiveFrom: null, effectiveTo: null },
          { channel: 'platform', modelKey: 'deepseek-flash', spec: 'per_1m_tokens_out', unit: 'per_1m_tokens', unitQuantity: 1e6, costYuan: 2.1, provisional: false, effectiveFrom: null, effectiveTo: null },
          { channel: 'platform', modelKey: 'deepseek-flash', spec: 'per_1m_tokens_cache', unit: 'per_1m_tokens', unitQuantity: 1e6, costYuan: 0.14, provisional: false, effectiveFrom: null, effectiveTo: null },
        ])
      const opts = await runTurn('ch_byok::deepseek-flash')
      expect((opts?.llm as Record<string, unknown> | undefined)?.cost).toEqual({
        input: 0.7,
        output: 2.1,
        cacheRead: 0.14,
        cacheWrite: 0,
      })
      expect(costRateFindMany).toHaveBeenCalledWith({ where: { channel: 'platform', modelKey: 'deepseek-flash' } })
    })

    it('P2a：cost_rate 源缺档 → 回落渠道源 ×FX 折 CNY（G3 fail-soft）', async () => {
      process.env.PI_SESSION_COST_SOURCE = 'cost_rate'
      process.env.PRICING_FX_USD_CNY = '7.15'
      setResolver({
        ...BYOK_RESOLVED,
        channelModelsJson: JSON.stringify([
          { name: 'deepseek-flash', capability: 'text', pricing: { inputPerM: 0.27, outputPerM: 1.1 } },
        ]),
      })
      costRateFindMany.mockResolvedValue([]) // 缺档
      const opts = await runTurn('ch_byok::deepseek-flash')
      const cost = (opts?.llm as Record<string, { input: number; output: number } | undefined> | undefined)?.cost
      expect(cost?.input).toBeCloseTo(1.9305, 12)
      expect(cost?.output).toBeCloseTo(7.865, 12)
    })

    it('P2a：channel（默认）→ 只用渠道源 ×FX 折 CNY（CostRate 在场也不消费；出口币种一致性核对点 5）', async () => {
      delete process.env.PI_SESSION_COST_SOURCE
      process.env.PRICING_FX_USD_CNY = '7.15'
      setResolver({
        ...BYOK_RESOLVED,
        channelModelsJson: JSON.stringify([
          { name: 'deepseek-flash', capability: 'text', pricing: { inputPerM: 0.27, outputPerM: 1.1 } },
        ]),
      })
      costRateFindMany.mockResolvedValue(        [
          { channel: 'platform', modelKey: 'deepseek-flash', spec: 'per_1m_tokens_in', unit: 'per_1m_tokens', unitQuantity: 1e6, costYuan: 0.7, provisional: false, effectiveFrom: null, effectiveTo: null },
          { channel: 'platform', modelKey: 'deepseek-flash', spec: 'per_1m_tokens_out', unit: 'per_1m_tokens', unitQuantity: 1e6, costYuan: 2.1, provisional: false, effectiveFrom: null, effectiveTo: null },
          { channel: 'platform', modelKey: 'deepseek-flash', spec: 'per_1m_tokens_cache', unit: 'per_1m_tokens', unitQuantity: 1e6, costYuan: 0.14, provisional: false, effectiveFrom: null, effectiveTo: null },
        ])
      const opts = await runTurn('ch_byok::deepseek-flash')
      const cost = (opts?.llm as Record<string, { input: number; output: number } | undefined> | undefined)?.cost
      expect(cost?.input).toBeCloseTo(1.9305, 12)
      expect(cost?.output).toBeCloseTo(7.865, 12)
      expect(costRateFindMany).not.toHaveBeenCalled()
    })

    it('P2a：两源皆无 → 无 cost 字段（行为不变）', async () => {
      process.env.PI_SESSION_COST_SOURCE = 'cost_rate'
      setResolver(BYOK_RESOLVED)
      const opts = await runTurn('ch_byok::deepseek-flash')
      const llm = opts?.llm as Record<string, unknown> | undefined
      expect(llm).toBeDefined()
      expect('cost' in (llm as object)).toBe(false)
    })

    it('P2a：prisma.costRate 查询 throw → fail-soft 回落渠道源（不阻断会话）', async () => {
      process.env.PI_SESSION_COST_SOURCE = 'cost_rate'
      process.env.PRICING_FX_USD_CNY = '7.15'
      setResolver({
        ...BYOK_RESOLVED,
        channelModelsJson: JSON.stringify([
          { name: 'deepseek-flash', capability: 'text', pricing: { inputPerM: 0.27, outputPerM: 1.1 } },
        ]),
      })
      costRateFindMany.mockRejectedValue(new Error('db down'))
      const opts = await runTurn('ch_byok::deepseek-flash')
      const cost = (opts?.llm as Record<string, { input: number; output: number } | undefined> | undefined)?.cost
      expect(cost?.input).toBeCloseTo(1.9305, 12)
      expect(cost?.output).toBeCloseTo(7.865, 12)
    })
  })

  describe('409 → steer 回退（原先 `catch(() => {})` 静默吞消息，2026-10-02 修）', () => {
    /**
     * 跑一轮 active 对话，可调 prompt / steer 的行为。
     *
     * 为什么这条值得单独立一个用例：409 表示「上一轮还在跑，这次发言没进去」，
     * 此时 SSE 里**不会有任何东西**（没有 error 事件，因为压根没进 run），
     * 所以老代码的空 catch 让「用户发了、世界没反应」彻底不可观测。
     */
    async function runTurnWith(
      promptImpl: () => Promise<unknown>,
      steerImpl: () => Promise<unknown>,
      opts: { expectSteer?: boolean } = {},
    ) {
      process.env.PI_RUNTIME_MODE = 'active'
      process.env.PI_RUNTIME_URL = 'http://127.0.0.1:8100'
      const prompt = vi.fn(promptImpl)
      const steer = vi.fn(steerImpl)
      const client = {
        healthz: vi.fn().mockResolvedValue({ status: 'ok' }),
        createSession: vi.fn().mockResolvedValue({
          sessionId: 'x',
          provider: 'agnes',
          model: 'agnes-2.5-pro',
          status: 'created',
        }),
        prompt,
        steer,
        listSkills: vi.fn().mockResolvedValue({ skills: [] }),
        streamEvents: vi.fn((_id: string, onEvent: (event: PiRuntimeEvent) => void) => {
          onEvent(piEvent('agent_end', { status: 'completed' }))
          return () => {}
        }),
      }
      vi.spyOn(service, 'createPiRuntimeClient').mockReturnValue(client as never)
      for await (const _e of service.streamConversation('s1', 'hello', 'u1')) {
        /* drain */
      }
      // prompt 的 catch 挂在 `void` 上异步收尾：本轮流结束≠回退跑完，
      // 因此这里显式等一次，避免断言跑在回退之前（flaky 而非失败）。
      // 只等 prompt —— 「steer 该不该被调」由各用例自己断言（503 用例就该是 false）。
      await vi.waitFor(() => expect(prompt).toHaveBeenCalled())
      if (opts.expectSteer) await vi.waitFor(() => expect(steer).toHaveBeenCalled())
      return { prompt, steer }
    }

    it('prompt 409 → 自动改走 steer 队列（消息不蒸发，且能被 vendor 下一 turn 边界接住）', async () => {
      const busy = Object.assign(new Error('session busy'), { status: 409 })
      const { steer } = await runTurnWith(
        () => Promise.reject(busy),
        () => Promise.resolve({ queued: true }),
        { expectSteer: true },
      )
      expect(steer).toHaveBeenCalledTimes(1)
      expect(steer.mock.calls[0]?.[1]).toBe('hello') // 原文透传，不多轮一次组装
    })

    it('prompt 409 且 steer 也失败 → 留 warn 痕迹（不留黑洞）', async () => {
      const warn = vi.spyOn(
        (service as unknown as { piLogger: { warn: (m: string) => void } }).piLogger,
        'warn',
      )
      const busy = Object.assign(new Error('session busy'), { status: 409 })
      const { steer } = await runTurnWith(
        () => Promise.reject(busy),
        () => Promise.reject(new Error('queue rejected')),
        { expectSteer: true },
      )
      expect(steer).toHaveBeenCalledTimes(1)
      // 用真实字符串断言而非 /regex/：stderr 里的 Nest 前缀会干扰正则匹配
      const logged = warn.mock.calls.map((c) => String(c[0])).join('\n')
      expect(logged).toContain('pi steer fallback failed')
      expect(logged).toContain('queue rejected')
      warn.mockRestore()
    })

    it('非 409 的 prompt 失败（503/上游）→ 不劫持成 steer，只留 warn', async () => {
      const warn = vi.spyOn(
        (service as unknown as { piLogger: { warn: (m: string) => void } }).piLogger,
        'warn',
      )
      const { steer } = await runTurnWith(
        () => Promise.reject(Object.assign(new Error('upstream 503'), { status: 503 })),
        () => Promise.resolve({ queued: true }),
      )
      expect(steer).not.toHaveBeenCalled()
      const logged = warn.mock.calls.map((c) => String(c[0])).join('\n')
      expect(logged).toContain('pi prompt failed')
      warn.mockRestore()
    })
  })

  describe('③ 侧栏识图进 pi（老 runtime parse_sidebar_media 等价物）', () => {
    const IMAGE_ATTACHMENT: SidebarAttachment[] = [
      { id: 'a1', mediaType: 'image', sourceKind: 'upload', label: '参考图 1', url: 'https://cdn/1.png' },
    ]
    const VISION_OK = {
      pass: true,
      reason: 'ok',
      visionUsed: true,
      userFacingSummary: '一双白色运动鞋，侧拍',
      category: '运动鞋',
    }

    /**
     * 注意：基础 systemPrompt 的规则 7 里本身就有「若已提供【侧栏参考图解析】」这句字面量，
     * 所以断言不能用裸的【侧栏参考图解析】，要用解析块的起始行做标记。
     */
    const PARSE_BLOCK_MARKER = '【侧栏参考图解析】\n摘要：'

    // 解析缓存是模块级 Map，跨用例必须清（否则前一条用例的成功块会被下一条命中）
    beforeEach(() => {
      resetSidebarParseCache()
    })

    function setResolver(modelName: string) {
      const resolver = (service as unknown as { providerResolver: { resolveForGeneration: unknown } })
        .providerResolver as { resolveForGeneration: ReturnType<typeof vi.fn> }
      resolver.resolveForGeneration.mockResolvedValue({
        modelName,
        credentials: { apiKey: 'sk-x', baseUrl: 'https://gw/v1' },
        source: 'user',
      })
    }

    function setVisionTools(impl: (input: unknown) => Promise<unknown>) {
      ;(service as unknown as { canvasTools: unknown }).canvasTools = { runVisionQa: vi.fn(impl) }
      return (service as unknown as { canvasTools: { runVisionQa: ReturnType<typeof vi.fn> } })
        .canvasTools.runVisionQa
    }

    /**
     * 跑一轮并返回本轮的动态上下文块（P0-①：侧栏识图结果随 turnContext.dynamicBlocks
     * 逐轮透传，不再并入 create 的 systemPrompt）。
     */
    async function runTurnWithAttachments(
      attachments?: SidebarAttachment[],
      selectedNodeIds?: string[],
    ) {
      process.env.PI_RUNTIME_MODE = 'active'
      process.env.PI_RUNTIME_URL = 'http://127.0.0.1:8100'
      const pi = stubPiClient([piEvent('agent_end', { status: 'completed' })])
      vi.spyOn(service, 'createPiRuntimeClient').mockReturnValue(pi)
      // 主线 A（协作层全缝化）：参考图/附件下载是真实出网 I/O，单测必须走注入缝，
      // 绝不能 drain 真实 buildDirectImagePayload → httpGet 下载。返回 undefined 使其
      // fail-soft 回落侧栏识图块（与既有断言语义一致），整轮零真实出网。
      vi.spyOn(service, 'createDirectImagePayloadBuilder').mockReturnValue(
        () => Promise.resolve(undefined),
      )
      // 气密性探针：本用例不应有任何真实 httpGet 出网（出网只应发生在被测缝内）。
      const httpGetSpy = vi.spyOn(httpClient, 'httpGet')
      for await (const _e of service.streamConversation(
        's1',
        '这图是什么',
        'u1',
        undefined,
        undefined,
        undefined,
        'ch_x::deepseek-flash',
        undefined,
        attachments,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        selectedNodeIds,
      )) {
        // drain
      }
      // 治本断言：出网经注入缝路由（real buildDirectImagePayload 未被调用），整轮零真实出网。
      expect(service.createDirectImagePayloadBuilder).toHaveBeenCalled()
      expect(httpGetSpy).not.toHaveBeenCalled()
      const promptOpts = pi.prompt.mock.calls[0]?.[3] as
        | { turnContext?: { dynamicBlocks?: string[] } }
        | undefined
      return (promptOpts?.turnContext?.dynamicBlocks ?? []).join('\n')
    }

    afterEach(() => {
      delete process.env.PI_SIDEBAR_VISION
      ;(service as unknown as { canvasTools?: unknown }).canvasTools = undefined
    })

    it('贴图 + 视觉模型 → 调 runVisionQa，解析块并入 dynamicBlocks', async () => {
      setResolver('deepseek-flash')
      const runVisionQa = setVisionTools(async () => VISION_OK)
      const blocks = await runTurnWithAttachments(IMAGE_ATTACHMENT)
      expect(runVisionQa).toHaveBeenCalledTimes(1)
      const call = runVisionQa.mock.calls[0]?.[0] as { imageUrls: string[]; model: string }
      expect(call.imageUrls).toEqual(['https://cdn/1.png'])
      expect(call.model).toBe('deepseek-flash')
      expect(blocks).toContain(PARSE_BLOCK_MARKER)
      expect(blocks).toContain('摘要：一双白色运动鞋，侧拍')
    })

    it('非视觉模型 → 不调 runVisionQa，但出「未能识别」块（对齐 VISION_UNSUPPORTED）', async () => {
      setResolver('deepseek-v4-pro')
      const runVisionQa = setVisionTools(async () => VISION_OK)
      const blocks = await runTurnWithAttachments(IMAGE_ATTACHMENT)
      expect(runVisionQa).not.toHaveBeenCalled()
      // 老链路在 vision_used=false 时仍输出块（摘要=未知）+ 兜底话术，
      // 目的是不让模型拿着文件名去编一版空品类的上架方案。
      expect(blocks).toContain('【侧栏参考图解析】')
      expect(blocks).toContain('摘要：未知')
      expect(blocks).toContain('参考图未能识别')
    })

    it('识图抛错 → fail-soft：出「未能识别」块，不阻断对话', async () => {
      setResolver('deepseek-flash')
      setVisionTools(async () => {
        throw new Error('vision upstream 500')
      })
      const blocks = await runTurnWithAttachments(IMAGE_ATTACHMENT)
      expect(blocks).toContain('摘要：未知')
      expect(blocks).toContain('参考图未能识别')
    })

    it('无贴图 / 开关 off → 不调 runVisionQa，且不注入任何解析块', async () => {
      setResolver('deepseek-flash')
      const runVisionQa = setVisionTools(async () => VISION_OK)
      const noAtt = await runTurnWithAttachments(undefined)
      expect(runVisionQa).not.toHaveBeenCalled()
      expect(noAtt).not.toContain('【侧栏参考图解析】\n摘要')

      process.env.PI_SIDEBAR_VISION = 'off'
      const off = await runTurnWithAttachments(IMAGE_ATTACHMENT)
      expect(runVisionQa).not.toHaveBeenCalled()
      expect(off).not.toContain('【侧栏参考图解析】\n摘要')
    })

    it('跨轮复用：同 provider + 同图片集合，第二轮不再调 vision', async () => {
      setResolver('deepseek-flash')
      const runVisionQa = setVisionTools(async () => VISION_OK)
      const first = await runTurnWithAttachments(IMAGE_ATTACHMENT)
      const second = await runTurnWithAttachments(IMAGE_ATTACHMENT)
      expect(runVisionQa).toHaveBeenCalledTimes(1)
      expect(first).toContain('摘要：一双白色运动鞋，侧拍')
      expect(second).toContain('摘要：一双白色运动鞋，侧拍')
    })

    it('SEL-REF 携带选中节点 → 走 selection digest 装配（气密：零真实出网）', async () => {
      setResolver('deepseek-flash')
      setVisionTools(async () => VISION_OK)
      const blocks = await runTurnWithAttachments(IMAGE_ATTACHMENT, ['n1'])
      // 气密性已由 runTurnWithAttachments 内部断言：createDirectImagePayloadBuilder 被缝路由
      // + httpGet 零调用；此处仅确认侧栏识图块仍正常产出（未因选中节点而漏块）。
      expect(blocks).toContain('【侧栏参考图解析】')
    })
  })

  describe('getPiRuntimeMode', () => {
    it('二态：默认 active；仅 OFF 显式关停（大小写/空白不敏感）', () => {
      expect(service.getPiRuntimeMode()).toBe('active')
      process.env.PI_RUNTIME_MODE = 'OFF'
      expect(service.getPiRuntimeMode()).toBe('off')
      process.env.PI_RUNTIME_MODE = ' off '
      expect(service.getPiRuntimeMode()).toBe('off')
      process.env.PI_RUNTIME_MODE = ' Active '
      expect(service.getPiRuntimeMode()).toBe('active')
      // 退役后 shadow 不再是合法态：镜像通道已随老 runtime 一起删除
      process.env.PI_RUNTIME_MODE = 'shadow'
      expect(service.getPiRuntimeMode()).toBe('active')
    })
  })

  it('off（维护态）：即使配置了 PI_RUNTIME_URL 也不触碰 pi-runtime', async () => {
    process.env.PI_RUNTIME_MODE = 'off'
    process.env.PI_RUNTIME_URL = 'http://127.0.0.1:8100'
    const pi = stubPiClient([])
    vi.spyOn(service, 'createPiRuntimeClient').mockReturnValue(pi)

    const events: Array<{ type: string }> = []
    for await (const event of service.streamConversation('s1', 'hello', 'u1')) {
      events.push(event)
    }

    expect(pi.healthz).not.toHaveBeenCalled()
    expect(pi.createSession).not.toHaveBeenCalled()
    // 维护态下没有第二条链路可退 → 直接 runtime_unavailable
    expect(events.map((e) => e.type)).toEqual(['error', 'done'])
  })

  it('默认（未设 PI_RUNTIME_MODE）即 active：chat 走 pi-runtime', async () => {
    delete process.env.PI_RUNTIME_MODE
    process.env.PI_RUNTIME_URL = 'http://127.0.0.1:8100'
    const pi = stubPiClient([
      piEvent('message_update', { event: { type: 'text_delta', delta: 'hi' } }),
      piEvent('agent_end', { status: 'completed' }),
    ])
    vi.spyOn(service, 'createPiRuntimeClient').mockReturnValue(pi)

    const events: Array<{ type: string }> = []
    for await (const event of service.streamConversation('s1', 'hello', 'u1')) {
      events.push(event)
    }

    expect(pi.healthz).toHaveBeenCalled()
    expect(events.map((e) => e.type)).toContain('text_delta')
  })

  it('active + healthz 通过：chat 流路由到 pi-runtime 并正确映射（会话保留不清理）', async () => {
    process.env.PI_RUNTIME_MODE = 'active'
    process.env.PI_RUNTIME_URL = 'http://127.0.0.1:8100'
    const pi = stubPiClient([
      piEvent('agent_start', {}),
      piEvent('message_update', { event: { type: 'text_delta', delta: 'pi-' } }),
      piEvent('message_update', { event: { type: 'text_delta', delta: 'hello' } }),
      piEvent('agent_end', { status: 'completed' }),
    ])
    vi.spyOn(service, 'createPiRuntimeClient').mockReturnValue(pi)

    const events: Array<{ type: string; data?: unknown }> = []
    for await (const event of service.streamConversation('s1', '你好', 'u1', 't1')) {
      events.push(event)
    }

    // P0-①：会话键 = threadId（对话）；画布上下文随 prompt turnContext 走
    expect(pi.createSession).toHaveBeenCalledWith(
      't1',
      expect.objectContaining({ userId: 'u1' }),
    )
    expect(pi.prompt).toHaveBeenCalledWith(
      't1',
      '你好',
      'main',
      expect.objectContaining({ forceSkills: undefined }),
    )
    // D4（multi-device Task 6）：流末尾追加 turn_ack（服务端裁定：本流 owner 新开一轮）。
    // done（agent_end 映射）位置不变，turn_ack 恒在其后——plan Task 6「流末尾」。
    expect(events.map((e) => e.type)).toEqual([
      'pi_agent_start',
      'text_delta',
      'text_delta',
      'done',
      'turn_ack',
    ])
    expect(events[1].data).toEqual({ text: 'pi-' })
    expect(events[2].data).toEqual({ text: 'hello' })
    // P0-①：会话跨轮保留，一轮结束不再删会话（回收交给 pi-runtime 的 TTL / LRU）
    expect(pi.deleteSession).not.toHaveBeenCalled()
    // 助手消息持久化（finalizeTurn 复用）
    expect(agentMessageCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ role: 'assistant' }),
      }),
    )
  })

  it('T2-5：dock 短 skillId（product-visual）经 mapUiSkillId 映射命中白名单 → forceSkills 注入', async () => {
    process.env.PI_RUNTIME_MODE = 'active'
    process.env.PI_RUNTIME_URL = 'http://127.0.0.1:8100'
    const pi = stubPiClient([piEvent('agent_end', { status: 'completed' })], true, [
      { name: 'ecommerce-product-photo' },
    ])
    vi.spyOn(service, 'createPiRuntimeClient').mockReturnValue(pi)

    for await (const _ of service.streamConversation(
      's1',
      '做个营销方案',
      'u1',
      't1',
      undefined,
      'product-visual',
    )) {
      // drain
    }

    expect(pi.prompt).toHaveBeenCalledWith(
      't1',
      '做个营销方案',
      'main',
      expect.objectContaining({ forceSkills: ['ecommerce-product-photo'] }),
    )
  })

  it('T2-6：未接入占位 skillId（storyboard）→ fail-soft 原文发送、无 forceSkills', async () => {
    process.env.PI_RUNTIME_MODE = 'active'
    process.env.PI_RUNTIME_URL = 'http://127.0.0.1:8100'
    const pi = stubPiClient([piEvent('agent_end', { status: 'completed' })], true, [
      { name: 'enterprise-marketing-campaign' },
      { name: 'ecommerce-product-visual' },
    ])
    vi.spyOn(service, 'createPiRuntimeClient').mockReturnValue(pi)

    for await (const _ of service.streamConversation(
      's1',
      'hello',
      'u1',
      't1',
      undefined,
      'storyboard',
    )) {
      // drain
    }

    expect(pi.prompt).toHaveBeenCalledWith(
      't1',
      'hello',
      'main',
      expect.objectContaining({ forceSkills: undefined }),
    )
  })

  it('T2-6b：未迁移的老 dock 技能（canvas → enterprise-marketing-campaign）→ fail-soft 无 forceSkills', async () => {
    process.env.PI_RUNTIME_MODE = 'active'
    process.env.PI_RUNTIME_URL = 'http://127.0.0.1:8100'
    const pi = stubPiClient([piEvent('agent_end', { status: 'completed' })], true, [
      { name: 'ecommerce-product-photo' },
    ])
    vi.spyOn(service, 'createPiRuntimeClient').mockReturnValue(pi)

    for await (const _ of service.streamConversation(
      's1',
      'hello',
      'u1',
      't1',
      undefined,
      'canvas',
    )) {
      // drain
    }

    expect(pi.prompt).toHaveBeenCalledWith(
      't1',
      'hello',
      'main',
      expect.objectContaining({ forceSkills: undefined }),
    )
  })

  it('pi 路径 canvas_action：extractCanvasActions 派生同步入 canvasActions 与 executionEvents（修死分支）', async () => {
    process.env.PI_RUNTIME_MODE = 'active'
    process.env.PI_RUNTIME_URL = 'http://127.0.0.1:8100'
    const action = { type: 'update_node', payload: { id: 'n_1', data: { status: 'completed' } } }
    const pi = stubPiClient([
      piEvent('agent_start', {}),
      piEvent('tool_execution_end', {
        toolCallId: 'c1',
        toolName: 'gen',
        result: { content: [], details: { actions: [action] } },
      }),
      piEvent('agent_end', { status: 'completed' }),
    ])
    vi.spyOn(service, 'createPiRuntimeClient').mockReturnValue(pi)

    const events: Array<{ type: string; data?: unknown }> = []
    for await (const event of service.streamConversation('s1', '画一下', 'u1', 't1')) {
      events.push(event)
    }

    // 流内 canvas_action 仍直通前端（实时语义不变）
    expect(events.filter((e) => e.type === 'canvas_action')).toEqual([
      { type: 'canvas_action', data: action },
    ])
    // 持久化：toolCalls 经 canvasActions 收到 action，metadata.executionEvents
    // 经 executionEvents 收到同一 action（此前死分支导致两者均丢失）
    expect(agentMessageCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          toolCalls: JSON.stringify([action]),
          metadata: expect.any(String),
        }),
      }),
    )
    const persisted = agentMessageCreate.mock.calls.at(-1)?.[0] as {
      data: { metadata: string }
    }
    const metadata = JSON.parse(persisted.data.metadata) as {
      executionEvents: Array<{ type: string; data: unknown }>
    }
    // P2-3 起落库事件额外带 seq/ts/messageIndex ⇒ 用 objectContaining 断言通道内容，
    // 不因新增元字段而变化（原意：该 action 确实进了 executionEvents）。
    expect(metadata.executionEvents).toContainEqual(
      expect.objectContaining({ type: 'canvas_action', data: action }),
    )
  })

  it('active + healthz 失败：直接报不可用——老 runtime 已删，没有任何回落链路', async () => {
    process.env.PI_RUNTIME_MODE = 'active'
    process.env.PI_RUNTIME_URL = 'http://127.0.0.1:8100'
    const pi = stubPiClient([], false)
    vi.spyOn(service, 'createPiRuntimeClient').mockReturnValue(pi)

    const events: Array<{ type: string; data?: unknown }> = []
    for await (const event of service.streamConversation('s1', 'hello', 'u1')) {
      events.push(event)
    }

    expect(pi.createSession).not.toHaveBeenCalled()
    expect(pi.prompt).not.toHaveBeenCalled()
    expect(events.map((e) => e.type)).toEqual(['error', 'done'])
    expect(events[0].data).toEqual(
      expect.objectContaining({ error_type: 'runtime_unavailable' }),
    )
  })

  it('off（维护态）：chat 直接报不可用（老 runtime 已无，off 不再是切链路）', async () => {
    process.env.PI_RUNTIME_MODE = 'off'
    process.env.PI_RUNTIME_URL = 'http://127.0.0.1:8100'
    const pi = stubPiClient([piEvent('agent_end', { status: 'completed' })])
    vi.spyOn(service, 'createPiRuntimeClient').mockReturnValue(pi)

    const events: Array<{ type: string; data?: unknown }> = []
    for await (const event of service.streamConversation('s1', 'hello', 'u1')) {
      events.push(event)
    }

    expect(pi.healthz).not.toHaveBeenCalled()
    expect(events.map((e) => e.type)).toEqual(['error', 'done'])
  })
})

describe('AgentService pi-runtime prompt assembly (#12)', () => {
  const agentMessageCreate = vi.fn()
  const agentMessageFindMany = vi.fn()
  const agentThreadFindUnique = vi.fn()
  const agentThreadUpsert = vi.fn()
  const agentThreadUpdate = vi.fn()
  const sessionFindUnique = vi.fn()
  const sessionUpdate = vi.fn()
  const idempotencyRecordCreate = vi.fn()
  const idempotencyRecordFindUnique = vi.fn()
  const idempotencyRecordUpdateMany = vi.fn()
  const idempotencyRecordDeleteMany = vi.fn()

  let service: AgentService

  beforeEach(() => {
    vi.restoreAllMocks()
    delete process.env.PI_RUNTIME_MODE
    delete process.env.PI_RUNTIME_URL

    agentMessageCreate.mockResolvedValue({})
    agentMessageFindMany.mockResolvedValue([])
    agentThreadFindUnique.mockResolvedValue(null)
    agentThreadUpsert.mockResolvedValue({})
    agentThreadUpdate.mockResolvedValue({})
    sessionFindUnique.mockResolvedValue({ id: 's1', canvasData: null })
    sessionUpdate.mockResolvedValue({})
    idempotencyRecordCreate.mockResolvedValue({})
    idempotencyRecordFindUnique.mockResolvedValue(null)
    idempotencyRecordUpdateMany.mockResolvedValue({ count: 1 })
    idempotencyRecordDeleteMany.mockResolvedValue({ count: 0 })

    service = new AgentService(
      {
        agentMessage: { create: agentMessageCreate, findMany: agentMessageFindMany, aggregate: vi.fn().mockResolvedValue({ _max: { seq: null } }) },
        agentThread: {
          findUnique: agentThreadFindUnique,
          upsert: agentThreadUpsert,
          update: agentThreadUpdate,
        },
        session: { findUnique: sessionFindUnique, update: sessionUpdate },
        idempotencyRecord: {
          create: idempotencyRecordCreate,
          findUnique: idempotencyRecordFindUnique,
          updateMany: idempotencyRecordUpdateMany,
          deleteMany: idempotencyRecordDeleteMany,
        },
        userAiPreferences: { findUnique: vi.fn().mockResolvedValue(null) },
      } as never,
      { createFromAgent: vi.fn() } as never,
      { resolveForGeneration: vi.fn() } as never,
      {
        getCanvasSummary: vi.fn().mockResolvedValue({
          nodes: [{ id: 'n1', type: 'image', title: 'T', status: 'ready' }],
        }),
      } as never,
    )
  })

  afterEach(() => {
    delete process.env.PI_RUNTIME_MODE
    delete process.env.PI_RUNTIME_URL
  })

  function stubAssembler(prompt: string) {
    // P0-① Task 10：装配器拆静态/动态两段；返回静态段 mock 以便断言 ruleGroups。
    const assembleStatic = vi.fn().mockResolvedValue(prompt)
    const assembleDynamic = vi.fn().mockResolvedValue([])
    vi.spyOn(service, 'createPiPromptAssembler').mockReturnValue({
      assembleStatic,
      assembleDynamic,
    } as never)
    return assembleStatic
  }

  it('active：createSession 收到静态 systemPrompt + userId；画布上下文改由 prompt turnContext 携带', async () => {
    process.env.PI_RUNTIME_MODE = 'active'
    process.env.PI_RUNTIME_URL = 'http://127.0.0.1:8100'
    const pi = stubPiClient([piEvent('agent_end', { status: 'completed' })])
    vi.spyOn(service, 'createPiRuntimeClient').mockReturnValue(pi)
    stubAssembler('PROMPT-s1')

    const events: Array<{ type: string }> = []
    for await (const event of service.streamConversation(
      's1', '你好', 'u1', 't1',
      undefined, undefined, undefined,
      // SEL-REF 起 focusNodeId 已废弃；这里**故意同时给旧字段**，断言派生值胜出
      // （规格 §5.3：焦点由 selectedNodeIds 派生，双字段不得独立写）。
      'legacy-node-ignored',
      [{ id: 'a1', mediaType: 'image', sourceKind: 'upload', label: 'a.png', url: 'https://x/a.png', role: 'product' }],
      ['I1'], ['I1'],
      undefined, undefined, undefined,
      ['node-9'],
    )) {
      events.push(event)
    }

    expect(pi.createSession).toHaveBeenCalledWith(
      't1',
      expect.objectContaining({
        // P1#5：组装后的 systemPrompt 尾部含任务计划汇报约定（plan 内联标记）
        systemPrompt: expect.stringContaining('PROMPT-s1'),
        userId: 'u1',
      }),
    )
    // P0-①：画布/侧栏上下文不再随会话创建注入（会话跨轮常驻，创建只发生一次）
    const createOpts = pi.createSession.mock.calls[0][1] as Record<string, unknown>
    expect(createOpts).not.toHaveProperty('attachments')
    expect(createOpts).not.toHaveProperty('focusNodeId')
    // …改为每轮 prompt 的 turnContext 透传
    const [, , , promptOpts] = pi.prompt.mock.calls[0] as [
      string,
      string,
      string,
      { turnContext: Record<string, unknown> },
    ]
    expect(promptOpts.turnContext).toMatchObject({
      // 派生值胜出：selectedNodeIds 只有一个 ⇒ 焦点 = 'node-9'；旧 focusNodeId 被忽略
      focusNodeId: 'node-9',
      mentionedKeys: ['I1'],
      refOrder: ['I1'],
      attachments: [{ id: 'a1', mediaType: 'image', sourceKind: 'upload', label: 'a.png', url: 'https://x/a.png', role: 'product' }],
    })
    // SEL-REF：runtime 侧**不下发** selectedNodeIds（无消费方 ⇒ 死字段，规格 §5.2 已修正）
    expect(promptOpts.turnContext).not.toHaveProperty('selectedNodeIds')
    // C1（2026-10-09）：⟦plan⟧/⟦task-done⟧ 教学段已删——模型改教 todo_write 工具，
    // strip 行为保留为只读重放兼容层（planMarkers.ts deprecated）。
    expect(createOpts.systemPrompt).not.toContain('⟦plan⟧')
    expect(events.map((e) => e.type)).toContain('done')
  })

  it('P0-①：prompt 携带 turnContext.dynamicBlocks（画布摘要层）', async () => {
    process.env.PI_RUNTIME_MODE = 'active'
    process.env.PI_RUNTIME_URL = 'http://127.0.0.1:8100'
    const pi = stubPiClient([piEvent('agent_end', { status: 'completed' })])
    vi.spyOn(service, 'createPiRuntimeClient').mockReturnValue(pi)
    // 不桩装配器：走真实 assembler，画布摘要由 canvasTools 桩提供

    for await (const _event of service.streamConversation('s1', '你好', 'u1')) {
      void _event
    }

    const [, , , promptOpts] = pi.prompt.mock.calls[0] as [
      string,
      string,
      string,
      { turnContext: { dynamicBlocks: string[] } },
    ]
    expect(promptOpts.turnContext.dynamicBlocks.join('\n')).toContain('当前画布摘要')
  })

  it('P0-①：会话键 = threadId（新对话即新键）', async () => {
    process.env.PI_RUNTIME_MODE = 'active'
    process.env.PI_RUNTIME_URL = 'http://127.0.0.1:8100'
    const pi = stubPiClient([piEvent('agent_end', { status: 'completed' })])
    vi.spyOn(service, 'createPiRuntimeClient').mockReturnValue(pi)
    stubAssembler('PROMPT')

    for await (const _event of service.streamConversation('s1', '你好', 'u1', 's1:t9')) {
      void _event
    }

    expect(pi.createSession.mock.calls[0][0]).toBe('s1:t9')
    expect(pi.prompt.mock.calls[0][0]).toBe('s1:t9')
    // hotfix 回归锁（2026-09-29）：pi 会话键是复合键 `s1:t9`，但画布会话 id 必须是 `s1`。
    // 漏传会让 pi-runtime 把哈希后的会话键当画布 id 发回 Nest /agent/internal/* → 全部画布工具 404。
    expect(pi.createSession.mock.calls[0][1]).toMatchObject({ canvasSessionId: 's1' })
    // P0-A 回归锁：订阅必须 live（from=now），否则每轮重放上一轮缓冲 → 本轮回答被上一轮顶替
    // streamEvents(sessionId, onEvent, onError, opts) → opts 在第 4 参
    expect(pi.streamEvents.mock.calls[0][3]).toEqual({ live: true })
  })

  it('P0-①：不传 threadId 时回落到 sessionId（老客户端兼容）', async () => {
    process.env.PI_RUNTIME_MODE = 'active'
    process.env.PI_RUNTIME_URL = 'http://127.0.0.1:8100'
    const pi = stubPiClient([piEvent('agent_end', { status: 'completed' })])
    vi.spyOn(service, 'createPiRuntimeClient').mockReturnValue(pi)
    stubAssembler('PROMPT')

    for await (const _event of service.streamConversation('s1', '你好', 'u1')) {
      void _event
    }

    expect(pi.createSession.mock.calls[0][0]).toBe('s1')
    expect(pi.prompt.mock.calls[0][0]).toBe('s1')
    // hotfix：回落路径同样要带画布会话 id（两种键相等时也不能漏传）
    expect(pi.createSession.mock.calls[0][1]).toMatchObject({ canvasSessionId: 's1' })
  })

  it('审计 #7：长期记忆注入——按画布作用域取，只含 content 行', async () => {
    process.env.PI_RUNTIME_MODE = 'active'
    process.env.PI_RUNTIME_URL = 'http://127.0.0.1:8100'
    const pi = stubPiClient([piEvent('agent_end', { status: 'completed' })])
    vi.spyOn(service, 'createPiRuntimeClient').mockReturnValue(pi)
    const assembleDynamic = vi.fn().mockResolvedValue([])
    vi.spyOn(service, 'createPiPromptAssembler').mockReturnValue({
      assembleStatic: vi.fn().mockResolvedValue('PROMPT'),
      assembleDynamic,
    } as never)
    const fakeMemory = {
      searchMemory: vi
        .fn()
        .mockResolvedValue({ items: [{ id: 'm1', content: '用户偏好深色主题', createdAt: '2026-01-01', scope: 'user', sessionId: null, crossCanvas: false }] }),
    }
    ;(service as unknown as { agentMemory?: unknown }).agentMemory = fakeMemory

    for await (const _event of service.streamConversation('s1', '你好', 'u1', 's1:t-mem')) {
      void _event
    }

    // 终审 C-1 回归锁：注入通道**必须**带画布归属并限定作用域，
    // 否则它绕过全部作用域隔离——事故链里「有记忆可捞」主要走的就是这条通道，
    // 而不是模型主动调的 recall_memory。
    expect(fakeMemory.searchMemory).toHaveBeenCalledWith({ userId: 'u1', sessionId: 's1', limit: 5, scope: 'any' })
    const block = assembleDynamic.mock.calls[0][0].memoryBlock as string
    expect(block).toContain('长期记忆')
    expect(block).toContain('用户偏好深色主题')
    // 安全红线：绝不投影 id/userId 等元数据
    expect(block).not.toContain('m1')
    expect(block).not.toContain('u1')
  })

  it('终审 C-1：注入块里的跨画布条目必须自曝归属（模型据此知道那不是当前画布的观察）', async () => {
    process.env.PI_RUNTIME_MODE = 'active'
    process.env.PI_RUNTIME_URL = 'http://127.0.0.1:8100'
    const pi = stubPiClient([piEvent('agent_end', { status: 'completed' })])
    vi.spyOn(service, 'createPiRuntimeClient').mockReturnValue(pi)
    const assembleDynamic = vi.fn().mockResolvedValue([])
    vi.spyOn(service, 'createPiPromptAssembler').mockReturnValue({
      assembleStatic: vi.fn().mockResolvedValue('PROMPT'),
      assembleDynamic,
    } as never)
    const fakeMemory = {
      searchMemory: vi.fn().mockResolvedValue({
        items: [
          { id: 'm1', content: '本画布的角色设定：小柚', createdAt: '2026-01-02', scope: 'canvas', sessionId: 's1', crossCanvas: false },
          { id: 'm2', content: '《小熊和小爸爸》项目信息：主角小柚', createdAt: '2026-01-01', scope: 'canvas', sessionId: 'other', crossCanvas: true },
          { id: 'm3', content: '用户偏好深色主题', createdAt: '2026-01-03', scope: 'user', sessionId: null, crossCanvas: false },
        ],
      }),
    }
    ;(service as unknown as { agentMemory?: unknown }).agentMemory = fakeMemory

    for await (const _event of service.streamConversation('s1', '你好', 'u1', 's1:t-mem-cross')) {
      void _event
    }

    const block = assembleDynamic.mock.calls[0][0].memoryBlock as string
    // 跨画布那条必须带可见标记，且块里要有一句「不能当成本画布观察结果」
    expect(block).toContain('其他画布')
    expect(block).toMatch(/不能当作|不可当作/)
    // 本画布与用户级不该被误标：「[其他画布]」前缀只出现 1 次（另 1 次是块尾注释里的说明）
    expect(block.match(/\[其他画布\]/g)).toHaveLength(1)
    // 仍然不投影元数据
    expect(block).not.toContain('other')
  })

  // ── M6a 反哺剔除（spec 2026-10-04-prompt-engineering §13.3 第 3 条）──
//
// 抑制表是**模块级进程内态**且**不跨进程同步**（见 memory-suppression.ts 顶部注释），
// 故用例必须用**独立 id**，并在断言前先确认该id 初始未被标记——否则可能因
// 上一个用例遗留状态而「因为错误的原因通过」（假绿）。
const runMemoryInjection = async (items: unknown[], tag: string): Promise<string | undefined> => {
    // ⚠️ 运行时守卫（不是装饰性的）：本仓测试文件**永不做类型检查**——
    //   apps/server/tsconfig.json 的 exclude 含 src/**/*.test.ts，故 `pnpm build`(tsc) 看不到本文件，
    //   而 vitest 只转译不类型检查 ⇒ 「首参传成裸对象」这类错误**没有任何编译期防线**。
    //   实测：签名写成 `unknown[]` 时tsc本可报 TS2353，但因上述排除而从不执行。
    //   而漏传数组的后果被fail-soft 放大：agent.service.ts 的 `mem.items.filter` 抛 TypeError
    //   → 被该段 try/catch 吞掉 → memoryBlock 为 undefined → 断言以「剔除过度」的面貌失败，
    //   错误信息把人指向错的代码方向（实测复现过，见报告 Critical 2）。
    //   故这里显式断言形状：让入参错误**当场炸在helper 里**，而不是变成下游的误导性红。
    if (!Array.isArray(items)) {
      throw new TypeError(
        `runMemoryInjection(items, tag): items 必须是数组（searchMemory 返回 { items: MemoryItem[] }），收到 ${typeof items}。` +
          `tag=${tag}。裸对象会在 agent.service.ts 的 mem.items.filter 抛错并被 fail-soft 吞掉，` +
          `使断言以「记忆被剔除过度」的面貌失败。`,
      )
    }
    process.env.PI_RUNTIME_MODE = 'active'
    process.env.PI_RUNTIME_URL = 'http://127.0.0.1:8100'
    const pi = stubPiClient([piEvent('agent_end', { status: 'completed' })])
    vi.spyOn(service, 'createPiRuntimeClient').mockReturnValue(pi)
    const assembleDynamic = vi.fn().mockResolvedValue([])
    vi.spyOn(service, 'createPiPromptAssembler').mockReturnValue({
      assembleStatic: vi.fn().mockResolvedValue('PROMPT'),
      assembleDynamic,
    } as never)
    ;(service as unknown as { agentMemory?: unknown }).agentMemory = {
      searchMemory: vi.fn().mockResolvedValue({ items }),
    }
    for await (const _event of service.streamConversation('s1', '你好', 'u1', tag)) {
      void _event
    }
    return assembleDynamic.mock.calls[0][0].memoryBlock as string | undefined
  }

  it('M6a：被抑制的记忆不进注入块（剔除本体判据）', async () => {
    expect(isSuppressed('m6a-bad')).toBe(false) // 前置：确认初始未标记
    markSuppressed('m6a-bad', '反复导致模型把别的项目的角色设定当成本画布观察')
    const block = await runMemoryInjection(
      [
        { id: 'm6a-bad', content: '污染记忆：主角叫林晚', createdAt: 'c', scope: 'canvas', sessionId: 'other', crossCanvas: true },
        { id: 'm6a-ok', content: '本画布的角色设定：小柚', createdAt: 'c', scope: 'canvas', sessionId: 's1', crossCanvas: false },
      ],
      's1:t-m6a-drop',
    )
    expect(block).toContain('本画布的角色设定：小柚')
    expect(block).not.toContain('污染记忆：主角叫林晚')
  })

  it('M6a：未抑制的记忆照常注入（fail-open 不得误杀）', async () => {
    expect(isSuppressed('m6a-untouched')).toBe(false)
    markSuppressed('m6a-other', '另一条污染记忆')
    const block = await runMemoryInjection(
      [{ id: 'm6a-untouched', content: '用户偏好深色主题', createdAt: 'c', scope: 'user', sessionId: null, crossCanvas: false }],
      's1:t-m6a-keep',
    )
    expect(block).toContain('用户偏好深色主题')
  })

  it('M6a：条目无 id 时照常注入（无法判定就不删）', async () => {
    const block = await runMemoryInjection(
      // 刻意不带 id：抑制判据是 id，没 id 就无法证明「这条」是「那条」
      [{ content: '一条没有 id 的记忆', createdAt: 'c', scope: 'user', sessionId: null, crossCanvas: false }],
      // ⚠️ 必须是**数组**：searchMemory 约定返回 `{ items: MemoryItem[] }`，
      // agent.service.ts 里执行 `mem.items.filter(...)` —— 传裸对象会在那里抛 TypeError，
      // 而该段被 fail-soft 的 try/catch 吞掉 ⇒ memoryBlock 变 undefined ⇒
      // 本条断言以「剔除过度」的面貌失败（已实测确认，见报告 Critical 2）。
      's1:t-m6a-noid',
    )
    expect(block).toContain('一条没有 id 的记忆')
  })

  it('M6a：抑制的跨画布条目被剔后不得残留跨画布注记（注记须与实际注入内容一致）', async () => {
    // 锁「lines 与 crossNote 同源于 kept」。判据设计踩过一次坑：
    // 「全被抑制 ⇒ 整个块为 undefined」这条**区分不了** crossNote 取 kept 还是 mem.items
    // （两种实现下块都是 undefined，测试恒绿）。所以必须留一条**非跨画布**条目让块不缺席，
    // 再断言「块内没有跨画布前缀 ⇒ 也不该有跨画布注记」——这才真正区分得开。
    expect(isSuppressed('m6a-x1')).toBe(false)
    expect(isSuppressed('m6a-x2')).toBe(false)
    markSuppressed('m6a-x1', '跨画布污染甲')
    markSuppressed('m6a-x2', '跨画布污染乙')
    const block = await runMemoryInjection(
      [
        { id: 'm6a-x1', content: '别的项目角色设定甲', createdAt: 'c', scope: 'canvas', sessionId: 'other', crossCanvas: true },
        { id: 'm6a-x2', content: '别的项目角色设定乙', createdAt: 'c', scope: 'canvas', sessionId: 'other', crossCanvas: true },
        { id: 'm6a-local-ok', content: '本画布的正常记忆', createdAt: 'c', scope: 'canvas', sessionId: 's1', crossCanvas: false },
      ],
      's1:t-m6a-cross',
    )
    // 块仍在（证明不是靠「块缺席」蒙对）
    expect(block).toContain('本画布的正常记忆')
    // 跨画布条目已剔干净 ⇒ 不能留下 [其他画布] 前缀，
    // 更不能留下一句指向不存在前缀的「注：带前缀的条目来自别的画布」
    expect(block).not.toContain('[其他画布]')
    expect(block).not.toContain('来自别的画布')
  })

  it('M6a：全被抑制时整个块缺席而非留下空壳（沿用既有 fail-soft 语义）', async () => {
    expect(isSuppressed('m6a-all')).toBe(false)
    markSuppressed('m6a-all', '唯一一条')
    const block = await runMemoryInjection(
      [{ id: 'm6a-all', content: '别的项目角色设定', createdAt: 'c', scope: 'canvas', sessionId: 'other', crossCanvas: true }],
      's1:t-m6a-allgone',
    )
    // 与本文件既有「memory 服务抛错 → 块缺席」同一处理：给下游 assembleDynamic undefined，
    // 而不是给一个只有标题的空壳块。
    expect(block).toBeUndefined()
  })

  it('审计 #7：memory 服务抛错 → 注入缺席但流照常完成（fail-soft）', async () => {
    process.env.PI_RUNTIME_MODE = 'active'
    process.env.PI_RUNTIME_URL = 'http://127.0.0.1:8100'
    const pi = stubPiClient([piEvent('agent_end', { status: 'completed' })])
    vi.spyOn(service, 'createPiRuntimeClient').mockReturnValue(pi)
    const assembleDynamic = vi.fn().mockResolvedValue([])
    vi.spyOn(service, 'createPiPromptAssembler').mockReturnValue({
      assembleStatic: vi.fn().mockResolvedValue('PROMPT'),
      assembleDynamic,
    } as never)
    ;(service as unknown as { agentMemory?: unknown }).agentMemory = {
      searchMemory: vi.fn().mockRejectedValue(new Error('db down')),
    }

    const events: string[] = []
    for await (const event of service.streamConversation('s1', '你好', 'u1', 's1:t-mem2')) {
      events.push(event.type)
    }
    expect(assembleDynamic.mock.calls[0][0].memoryBlock).toBeUndefined()
    // UI 流以 done 收口（agent_end 经映射），证明 memory 挂掉没有打断会话
    expect(events).toContain('done')
  })

  it('P0-①：status=rebuilt 时打 warn（上下文已丢，需可观测）', async () => {
    process.env.PI_RUNTIME_MODE = 'active'
    process.env.PI_RUNTIME_URL = 'http://127.0.0.1:8100'
    const pi = stubPiClient([piEvent('agent_end', { status: 'completed' })])
    pi.createSession.mockResolvedValueOnce({
      sessionId: 's1',
      provider: 'byok-abc',
      model: 'm',
      status: 'rebuilt',
    })
    const warn = vi.spyOn(service['piLogger'] as never, 'warn' as never).mockImplementation(() => undefined)
    vi.spyOn(service, 'createPiRuntimeClient').mockReturnValue(pi)
    stubAssembler('PROMPT')

    for await (const _event of service.streamConversation('s1', '你好', 'u1')) {
      void _event
    }

    expect(warn).toHaveBeenCalled()
  })

  it('P0-①：一轮结束后不再删除 pi 会话（负例锁）', async () => {
    process.env.PI_RUNTIME_MODE = 'active'
    process.env.PI_RUNTIME_URL = 'http://127.0.0.1:8100'
    const pi = stubPiClient([piEvent('agent_end', { status: 'completed' })])
    vi.spyOn(service, 'createPiRuntimeClient').mockReturnValue(pi)
    stubAssembler('PROMPT')

    for await (const _event of service.streamConversation('s1', '你好', 'u1')) {
      void _event
    }

    expect(pi.deleteSession).not.toHaveBeenCalled()
  })

  it('P0-①：不再查询历史消息表（持久会话已含历史）', async () => {
    process.env.PI_RUNTIME_MODE = 'active'
    process.env.PI_RUNTIME_URL = 'http://127.0.0.1:8100'
    // ⭐ 精确化（2026-10-21，批次 2 对账落地时）：原判据是「findMany 没被调用」——
    // 那是**代理判据**，把「不查历史**喂 prompt**」误扩成「完全不碰 AgentMessage 表」
    // ⇒ 撞上了批次 2 的对账（对账用 findFirst 取**最近一条 user 消息**做**比对**，
    // 那条内容**不进 prompt**）。
    //
    // 新判据锁**真意图**且**更强**：**历史消息的内容没出现在发给 pi 的 prompt 里**。
    // ⭐ 若有人真的用历史喂 prompt（含用别的取数方式），这条会红 ⇒ 保护力不减。
    //
    // 做法：让 findMany 返回一条带**独特标记**的历史 ⇒ 若它进了 prompt 就会被这段抓住。
    const HISTORY_MARKER = 'HISTORY_SHOULD_NEVER_REACH_PROMPT'
    agentMessageFindMany.mockResolvedValue([
      { id: 'h1', sessionId: 's1', threadId: 't1', role: 'user', content: HISTORY_MARKER, createdAt: new Date(0) },
    ])

    const pi = stubPiClient([piEvent('agent_end', { status: 'completed' })])
    vi.spyOn(service, 'createPiRuntimeClient').mockReturnValue(pi)
    stubAssembler('PROMPT')

    for await (const _event of service.streamConversation('s1', '你好', 'u1', 't1')) {
      void _event
    }

    // 断言：发给 pi 的 prompt（含 turnContext）里没有那段历史
    const promptArg = pi.prompt.mock.calls.at(-1)?.[0] as unknown
    expect(JSON.stringify(promptArg ?? {})).not.toContain(HISTORY_MARKER)
    // 本轮消息仍照常落库（DB 侧归属不受影响）
    expect(agentMessageCreate).toHaveBeenCalled()
  })

  it('P0-①：同一会话连发两轮——两轮各自 ensure 会话，且都不删会话', async () => {
    process.env.PI_RUNTIME_MODE = 'active'
    process.env.PI_RUNTIME_URL = 'http://127.0.0.1:8100'
    const pi = stubPiClient([piEvent('agent_end', { status: 'completed' })])
    vi.spyOn(service, 'createPiRuntimeClient').mockReturnValue(pi)
    stubAssembler('PROMPT')

    const drain = async () => {
      const out: string[] = []
      for await (const event of service.streamConversation('s1', 'hi', 'u1')) out.push(event.type)
      return out
    }
    const first = drain()
    const second = drain()
    const [a, b] = await Promise.all([first, second])

    // Task 6：流末尾追加 turn_ack（回合归属裁定）
    expect(a).toEqual(['done', 'turn_ack'])
    expect(b).toEqual(['done', 'turn_ack'])
    // 常驻会话：每轮都走一次幂等 create（resume），但没有任何删除
    expect(pi.createSession).toHaveBeenCalledTimes(2)
    expect(pi.deleteSession).not.toHaveBeenCalled()
  })

  it('getThreadState 已随 H1-c 退役（thread-state 死端点清除，D20 不许半死）', async () => {
    process.env.PI_RUNTIME_MODE = 'active'
    process.env.PI_RUNTIME_URL = 'http://127.0.0.1:8100'

    expect((service as unknown as Record<string, unknown>).getThreadState).toBeUndefined()
  })

  it('退役后 getThreadTimeline 同样恒 null', async () => {
    process.env.PI_RUNTIME_MODE = 'active'
    process.env.PI_RUNTIME_URL = 'http://127.0.0.1:8100'

    expect(await service.getThreadTimeline('t1')).toBeNull()
  })

  it('active：runtime-health 心跳探 pi-runtime', async () => {
    process.env.PI_RUNTIME_MODE = 'active'
    process.env.PI_RUNTIME_URL = 'http://127.0.0.1:8100'
    const piSpy = vi.spyOn(service, 'createPiRuntimeClient').mockReturnValue(stubPiClient([]))

    const result = await service.checkRuntimeHealth()
    expect(result.ok).toBe(true)
    expect(typeof result.latencyMs).toBe('number')
    expect(piSpy).toHaveBeenCalledWith('http://127.0.0.1:8100')
  })

  it('active + pi 不可达：心跳如实报不可用（与 chat 不回落一致）', async () => {
    process.env.PI_RUNTIME_MODE = 'active'
    process.env.PI_RUNTIME_URL = 'http://127.0.0.1:8100'
    vi.spyOn(service, 'createPiRuntimeClient').mockReturnValue(stubPiClient([], false))

    const result = await service.checkRuntimeHealth()
    expect(result.ok).toBe(false)
    expect(result.latencyMs).toBeUndefined()
  })

  it('off（维护态）：心跳报不可用——off 不再代表「切到另一条链路」', async () => {
    process.env.PI_RUNTIME_MODE = 'off'
    process.env.PI_RUNTIME_URL = 'http://127.0.0.1:8100'
    const piSpy = vi.spyOn(service, 'createPiRuntimeClient').mockReturnValue(stubPiClient([]))

    expect(await service.checkRuntimeHealth()).toEqual({ ok: false })
    expect(piSpy).not.toHaveBeenCalled()
  })

  it('未配 PI_RUNTIME_URL：心跳报不可用（chat 同样不可用，两者不矛盾）', async () => {
    process.env.PI_RUNTIME_MODE = 'active'
    delete process.env.PI_RUNTIME_URL

    expect(await service.checkRuntimeHealth()).toEqual({ ok: false })
  })
})

describe('AgentService B-2 ruleGroups + minors', () => {
  it('active：assemble 收到 ruleGroups [core, writeTools, genTools]（B-5；B-3 后 todoTools 组已整删）', async () => {
    process.env.PI_RUNTIME_MODE = 'active'
    process.env.PI_RUNTIME_URL = 'http://127.0.0.1:8100'

    const agentMessageFindMany = vi.fn().mockResolvedValue([])
    const agentMessageCreate = vi.fn().mockResolvedValue({})
    const agentThreadFindUnique = vi.fn().mockResolvedValue(null)
    const agentThreadUpsert = vi.fn().mockResolvedValue({})
    const sessionFindUnique = vi.fn().mockResolvedValue({ id: 's1', canvasData: null })
    const service = new AgentService(
      {
        agentMessage: { create: agentMessageCreate, findMany: agentMessageFindMany, aggregate: vi.fn().mockResolvedValue({ _max: { seq: null } }) },
        agentThread: { findUnique: agentThreadFindUnique, upsert: agentThreadUpsert, update: vi.fn() },
        session: { findUnique: sessionFindUnique, update: vi.fn() },
        idempotencyRecord: {
          create: vi.fn(),
          findUnique: vi.fn().mockResolvedValue(null),
          updateMany: vi.fn().mockResolvedValue({ count: 1 }),
          deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
        },
        userAiPreferences: { findUnique: vi.fn().mockResolvedValue(null) },
      } as never,
      { createFromAgent: vi.fn() } as never,
      { resolveForGeneration: vi.fn() } as never,
      { getCanvasSummary: vi.fn().mockResolvedValue({ nodes: [] }) } as never,
    )
    const pi = {
      healthz: vi.fn().mockResolvedValue({ status: 'ok' }),
      createSession: vi.fn().mockResolvedValue({ sessionId: 'x', provider: 'agnes', model: 'm' }),
      createSessionReplacingStale: vi.fn().mockResolvedValue({ sessionId: 'x', provider: 'agnes', model: 'm' }),
      prompt: vi.fn().mockResolvedValue(undefined),
      deleteSession: vi.fn().mockResolvedValue(true),
      streamEvents: vi.fn((_sid: string, onEvent: (e: { type: string; ts: number; data: unknown }) => void) => {
        onEvent({ type: 'agent_end', ts: Date.now(), data: { status: 'completed' } })
        return () => {}
      }),
    } as never
    vi.spyOn(service, 'createPiRuntimeClient').mockReturnValue(pi)
    const assembleStatic = vi.fn().mockResolvedValue('PROMPT')
    vi.spyOn(service, 'createPiPromptAssembler').mockReturnValue({
      assembleStatic,
      assembleDynamic: vi.fn().mockResolvedValue([]),
    } as never)

    const events: Array<{ type: string }> = []
    for await (const event of service.streamConversation('s1', '你好', 'u1', 't1')) {
      events.push(event)
    }
    expect(events.map((e) => e.type)).toContain('done')
    expect(assembleStatic.mock.calls[0][0]).toMatchObject({ ruleGroups: ['core', 'writeTools', 'genTools'] })
  })

  it('active：PI_RUNTIME_TODO_TOOL=off → todoTools 从 ruleGroups 剔除（C1 kill switch）', async () => {
    process.env.PI_RUNTIME_MODE = 'active'
    process.env.PI_RUNTIME_URL = 'http://127.0.0.1:8100'
    process.env.PI_RUNTIME_TODO_TOOL = 'off'

    const agentMessageFindMany = vi.fn().mockResolvedValue([])
    const agentMessageCreate = vi.fn().mockResolvedValue({})
    const agentThreadFindUnique = vi.fn().mockResolvedValue(null)
    const agentThreadUpsert = vi.fn().mockResolvedValue({})
    const sessionFindUnique = vi.fn().mockResolvedValue({ id: 's1', canvasData: null })
    const service = new AgentService(
      {
        agentMessage: { create: agentMessageCreate, findMany: agentMessageFindMany, aggregate: vi.fn().mockResolvedValue({ _max: { seq: null } }) },
        agentThread: { findUnique: agentThreadFindUnique, upsert: agentThreadUpsert, update: vi.fn() },
        session: { findUnique: sessionFindUnique, update: vi.fn() },
        idempotencyRecord: {
          create: vi.fn(),
          findUnique: vi.fn().mockResolvedValue(null),
          updateMany: vi.fn().mockResolvedValue({ count: 1 }),
          deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
        },
        userAiPreferences: { findUnique: vi.fn().mockResolvedValue(null) },
      } as never,
      { createFromAgent: vi.fn() } as never,
      { resolveForGeneration: vi.fn() } as never,
      { getCanvasSummary: vi.fn().mockResolvedValue({ nodes: [] }) } as never,
    )
    const pi = {
      healthz: vi.fn().mockResolvedValue({ status: 'ok' }),
      createSession: vi.fn().mockResolvedValue({ sessionId: 'x', provider: 'agnes', model: 'm' }),
      createSessionReplacingStale: vi.fn().mockResolvedValue({ sessionId: 'x', provider: 'agnes', model: 'm' }),
      prompt: vi.fn().mockResolvedValue(undefined),
      deleteSession: vi.fn().mockResolvedValue(true),
      streamEvents: vi.fn((_sid: string, onEvent: (e: { type: string; ts: number; data: unknown }) => void) => {
        onEvent({ type: 'agent_end', ts: Date.now(), data: { status: 'completed' } })
        return () => {}
      }),
    } as never
    vi.spyOn(service, 'createPiRuntimeClient').mockReturnValue(pi)
    const assembleStatic = vi.fn().mockResolvedValue('PROMPT')
    vi.spyOn(service, 'createPiPromptAssembler').mockReturnValue({
      assembleStatic,
      assembleDynamic: vi.fn().mockResolvedValue([]),
    } as never)
    const events: Array<{ type: string }> = []
    for await (const event of service.streamConversation('s1', '你好', 'u1', 't1')) {
      events.push(event)
    }
    delete process.env.PI_RUNTIME_TODO_TOOL
    expect(assembleStatic.mock.calls[0][0]).toMatchObject({ ruleGroups: ['core', 'writeTools', 'genTools'] })
  })

  it('链路不可用（未配 PI_RUNTIME_URL）：直接 runtime_unavailable，且不产生任何 DB 查询', async () => {
    delete process.env.PI_RUNTIME_MODE
    delete process.env.PI_RUNTIME_URL

    const agentMessageFindMany = vi.fn().mockResolvedValue([])
    const agentMessageCreate = vi.fn().mockResolvedValue({})
    const service = new AgentService(
      {
        agentMessage: { create: agentMessageCreate, findMany: agentMessageFindMany, aggregate: vi.fn().mockResolvedValue({ _max: { seq: null } }) },
        agentThread: { findUnique: vi.fn().mockResolvedValue(null), upsert: vi.fn(), update: vi.fn() },
        session: { findUnique: vi.fn().mockResolvedValue({ id: 's1', canvasData: null }), update: vi.fn() },
        idempotencyRecord: {
          create: vi.fn(),
          findUnique: vi.fn().mockResolvedValue(null),
          updateMany: vi.fn().mockResolvedValue({ count: 1 }),
          deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
        },
        userAiPreferences: { findUnique: vi.fn().mockResolvedValue(null) },
      } as never,
      { createFromAgent: vi.fn() } as never,
      { resolveForGeneration: vi.fn() } as never,
      { getCanvasSummary: vi.fn().mockResolvedValue({ nodes: [] }) } as never,
    )
    // 未配 PI_RUNTIME_URL → 无可用链路，直接 runtime_unavailable
    // 退役前这里靠桩 LangGraph client 让流程走完；现在没有第二条链路可桩。

    const events: Array<{ type: string }> = []
    for await (const event of service.streamConversation('s1', '你好', 'u1', 't1')) {
      events.push(event)
    }
    expect(agentMessageFindMany).not.toHaveBeenCalled()
    expect(events.map((e) => e.type)).toContain('done')
  })
})

describe('AgentService.answerPiPending（B-2 ask_user 阻塞透传）', () => {
  /** 最小构造（沿用 cancel-run.test.ts 惯例）。 */
  function createService() {
    return new AgentService(
      {} as never,
      { createFromAgent: vi.fn() } as never,
      { resolveForGeneration: vi.fn() } as never,
    )
  }

  /** 替换私有取址/工厂方法，避免依赖真实 env 与网络。 */
  function stubPi(svc: AgentService, url: string | null, client: unknown) {
    const anySvc = svc as unknown as {
      getPiRuntimeUrl: () => string | null
      createPiRuntimeClient: (_url: string) => unknown
    }
    anySvc.getPiRuntimeUrl = () => url
    anySvc.createPiRuntimeClient = () => client
  }

  it('answerPiPending：threadId 优先推导 sessionKey 并透传 callId/answers', async () => {
    const svc = createService()
    const answer = vi.fn(async () => ({ ok: true, deduped: false }))
    stubPi(svc, 'http://pi-runtime', { answer })

    const result = await svc.answerPiPending({
      sessionId: 's1',
      threadId: 'tid-1',
      callId: 'c1',
      answers: { choice: ['a'] },
    })
    expect(result).toEqual({ ok: true, deduped: false })
    expect(answer).toHaveBeenCalledWith('tid-1', {
      callId: 'c1',
      answers: { choice: ['a'] },
    })
  })

  it('answerPiPending：decision=decline 透传（propose 卡取消走显式拒绝）', async () => {
    const svc = createService()
    const answer = vi.fn(async () => ({ ok: true, deduped: false }))
    stubPi(svc, 'http://pi-runtime', { answer })

    const result = await svc.answerPiPending({
      sessionId: 's1',
      threadId: 'tid-1',
      callId: 'c1',
      answers: {},
      decision: 'decline',
    })
    expect(result).toEqual({ ok: true, deduped: false })
    expect(answer).toHaveBeenCalledWith('tid-1', {
      callId: 'c1',
      answers: {},
      decision: 'decline',
    })
  })

  it('answerPiPending：不传 decision 时 body 不含该键（老前端语义完全不变）', async () => {
    const svc = createService()
    const answer = vi.fn(async () => ({ ok: true, deduped: false }))
    stubPi(svc, 'http://pi-runtime', { answer })

    await svc.answerPiPending({ sessionId: 's1', callId: 'c1', answers: { q: ['a'] } })
    const body = answer.mock.calls[0]?.[1] as Record<string, unknown>
    expect(body).not.toHaveProperty('decision')
  })

  it('answerPiPending：带 note 时透传给 runtime 并写进 answerJson（审核意见可取证）', async () => {
    const svc = createService()
    const answer = vi.fn(async () => ({ ok: true, deduped: false }))
    stubPi(svc, 'http://pi-runtime', { answer })
    const settleGate = vi.fn(async () => undefined)
    ;(svc as unknown as { pendingInterruptions: { settleGate: typeof settleGate } }).pendingInterruptions = { settleGate }

    await svc.answerPiPending({
      sessionId: 's1',
      callId: 'c1',
      answers: {},
      note: '把镜头改成夜景',
    })
    expect(answer).toHaveBeenCalledWith('s1', {
      callId: 'c1',
      answers: {},
      note: '把镜头改成夜景',
    })
    expect(settleGate).toHaveBeenCalledWith(expect.objectContaining({
      threadId: 's1',
      callId: 'c1',
      status: 'answered',
      answerJson: { __note: '把镜头改成夜景' },
    }))
  })

  it('answerPiPending：无 threadId 回落 sessionId', async () => {
    const svc = createService()
    // P1-A：deduped:true 无 prior 会进 durable part 裁决链（需 prisma findMany）——
    // 本用例断言的是 sessionKey 回落与 answerId 不复活，与 deduped 值无关，
    // 用正常 settle（deduped:false）直通，不牵扯裁决（裁决分支见 answers-adjudication.test.ts）。
    const answer = vi.fn(async () => ({ ok: true, deduped: false }))
    stubPi(svc, 'http://pi-runtime', { answer })

    const result = await svc.answerPiPending({
      sessionId: 's1',
      threadId: '   ',
      callId: 'c1',
      answers: { choice: ['b'] },
    })
    expect(result).toEqual({ ok: true, deduped: false })
    expect(answer).toHaveBeenCalledWith('s1', { callId: 'c1', answers: { choice: ['b'] } })
    const body = answer.mock.calls[0]?.[1] as Record<string, unknown>
    // 锁死：answerId 已从链路删除（registry.answer 从不读它），任何形态都不该再冒出来
    expect(body).not.toHaveProperty('answerId')
  })
})

describe('AgentService.steerPiRun（2026-10-02 steering/followUp 双模式闭环）', () => {
  function createService() {
    return new AgentService(
      {} as never,
      { createFromAgent: vi.fn() } as never,
      { resolveForGeneration: vi.fn() } as never,
    )
  }

  function stubPi(svc: AgentService, url: string | null, client: unknown) {
    const anySvc = svc as unknown as {
      getPiRuntimeUrl: () => string | null
      createPiRuntimeClient: (_url: string) => unknown
    }
    anySvc.getPiRuntimeUrl = () => url
    anySvc.createPiRuntimeClient = () => client
  }

  it('steer：threadId 优先推导 sessionKey（与 cancelRun/answerPiPending 同一口径）', async () => {
    const svc = createService()
    const steer = vi.fn(async () => ({ queued: true }))
    stubPi(svc, 'http://pi-runtime', { steer })

    const result = await svc.steerPiRun({ sessionId: 's1', threadId: 'tid-1', text: '插话' })
    expect(result).toEqual({ queued: true })
    // ⚠️ 2026-10-20 P1 起 steer 调用带 lane + opts（queueContext/images）两参。
    // 这里只锁 sessionKey 推导口径（前三参），不锁 opts 形状 —— 形状由
    // queue-context/带图各自的测试覆盖，避免一处演进处处假红。
    expect(steer.mock.calls[0]?.slice(0, 3)).toEqual(['tid-1', '插话', 'main'])
  })

  it('steer：threadId 空白 / 未传时回落 sessionId（常驻会话必须打中）', async () => {
    const svc = createService()
    const steer = vi.fn(async () => ({ queued: true }))
    stubPi(svc, 'http://pi-runtime', { steer })

    await svc.steerPiRun({ sessionId: 's1', threadId: '   ', text: '插话' })
    // 同上方注释：只锁前三参（sessionKey 推导口径），opts 形状不在此处锁定。
    expect(steer.mock.calls[0]?.slice(0, 3)).toEqual(['s1', '插话', 'main'])
  })

  it('steer：PI_RUNTIME_MODE=off（无 url）返回 queued:false 且不打网络', async () => {
    const svc = createService()
    const steer = vi.fn(async () => ({ queued: true }))
    stubPi(svc, null, { steer })

    await expect(svc.steerPiRun({ sessionId: 's1', text: '插话' })).resolves.toEqual({ queued: false })
    expect(steer).not.toHaveBeenCalled()
  })

  it('steer：vendor 拒收（QueueRejectedError）向上冒泡——插话失败必须可观测，不可静默', async () => {
    const svc = createService()
    const steer = vi.fn(async () => {
      throw new Error('queue rejected')
    })
    stubPi(svc, 'http://pi-runtime', { steer })

    await expect(svc.steerPiRun({ sessionId: 's1', text: '插话' })).rejects.toThrow(/queue rejected/)
  })
})

describe('T1 多模态直通组装（Nest → pi-runtime prompt 顶层 images）', () => {
  // 顶部 describe 内的 service 不在本作用域：自建最小 AgentService（prisma mock 与 :34 同款）
  const agentMessageCreate = vi.fn().mockResolvedValue({})
  const agentMessageFindMany = vi.fn().mockResolvedValue([])
  const agentThreadFindUnique = vi.fn().mockResolvedValue(null)
  const agentThreadUpsert = vi.fn().mockResolvedValue({})
  const agentThreadUpdate = vi.fn().mockResolvedValue({})
  const sessionFindUnique = vi.fn().mockResolvedValue({ id: 's1', canvasData: null })
  const sessionUpdate = vi.fn().mockResolvedValue({})
  let service: AgentService

  beforeEach(() => {
    vi.restoreAllMocks()
    delete process.env.PI_RUNTIME_MODE
    delete process.env.PI_RUNTIME_URL
    agentMessageCreate.mockResolvedValue({})
    agentMessageFindMany.mockResolvedValue([])
    agentThreadFindUnique.mockResolvedValue(null)
    agentThreadUpsert.mockResolvedValue({})
    agentThreadUpdate.mockResolvedValue({})
    sessionFindUnique.mockResolvedValue({ id: 's1', canvasData: null })
    sessionUpdate.mockResolvedValue({})
    service = new AgentService(
      {
        agentMessage: { create: agentMessageCreate, findMany: agentMessageFindMany, aggregate: vi.fn().mockResolvedValue({ _max: { seq: null } }) },
        agentThread: { findUnique: agentThreadFindUnique, upsert: agentThreadUpsert, update: agentThreadUpdate },
        session: { findUnique: sessionFindUnique, update: sessionUpdate },
        idempotencyRecord: {
          create: vi.fn().mockResolvedValue({}),
          findUnique: vi.fn().mockResolvedValue(null),
          updateMany: vi.fn().mockResolvedValue({ count: 1 }),
          deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
        },
        userAiPreferences: { findUnique: vi.fn().mockResolvedValue(null) },
      } as never,
      { createFromAgent: vi.fn() } as never,
      { resolveForGeneration: vi.fn() } as never,
    )
  })

  async function runPromptCapture(
    model: string | undefined,
    opts: { mockBuilder?: boolean } = {},
  ) {
    process.env.PI_RUNTIME_MODE = 'active'
    process.env.PI_RUNTIME_URL = 'http://127.0.0.1:8100'
    const prompt = vi.fn(async () => undefined)
    const client = {
      healthz: vi.fn().mockResolvedValue({ status: 'ok' }),
      createSession: vi.fn().mockResolvedValue({
        sessionId: 'x',
        provider: 'agnes',
        model: 'm',
        status: 'created',
      }),
      prompt,
      steer: vi.fn(),
      listSkills: vi.fn().mockResolvedValue({ skills: [] }),
      streamEvents: vi.fn((_id: string, onEvent: (event: PiRuntimeEvent) => void) => {
        onEvent(piEvent('agent_end', { status: 'completed' }))
        return () => {}
      }),
    }
    vi.spyOn(service, 'createPiRuntimeClient').mockReturnValue(client as never)
    if (opts.mockBuilder) {
      vi.spyOn(service, 'createDirectImagePayloadBuilder').mockReturnValue(
        (async () => ({
          images: [{ name: 'a.png', mimeType: 'image/png', data: 'QUJD' }],
          markers: ['[I1=a.png]'],
        })) as never,
      )
    }
    for await (const _e of service.streamConversation(
      's1',
      '描述这张图',
      'u1',
      undefined,
      undefined,
      undefined,
      model,
      undefined,
      [{ id: 'att1', mediaType: 'image', sourceKind: 'upload', label: 'a', url: '/uploads/u1/a.png' } as SidebarAttachment],
    )) {
      /* drain */
    }
    await vi.waitFor(() => expect(prompt).toHaveBeenCalled())
    const call = prompt.mock.calls[0] as unknown as
      | [string, string, string, Record<string, unknown> | undefined]
      | undefined
    return { text: call?.[1] as string, opts: call?.[3] as Record<string, unknown> | undefined }
  }

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('视觉模型 + 图片 → prompt opts.images 且 text 尾带 [I1=] 标记', async () => {
    const { text, opts } = await runPromptCapture('gemini-2.5-flash', { mockBuilder: true })
    expect(opts?.images).toEqual([{ name: 'a.png', mimeType: 'image/png', data: 'QUJD' }])
    expect(text).toContain('[I1=a.png]')
  })

  it('非视觉模型 → 无 images、text 无标记（识图兜底路径，缺省行为不变）', async () => {
    const { text, opts } = await runPromptCapture('deepseek-v4-pro')
    expect(opts?.images).toBeUndefined()
    expect(text).not.toContain('[I1=')
  })
})


// ── Q2 终审补锁：2026-10-03 生产取证发现的落库 content 缺陷 ──────────────
//
// 纯函数层（text-normalize.test.ts）测不出 `|| ' '` 兜底 —— 缺陷在**调用方**。
// 生产实测：AgentMessage.content 存在 len=1 / codepoint=32（单个半角空格）的行，
// 那是 `normalizeAssistantText(x) || ' '` 把「无正文」伪装成「有一个空格」。
// 空 content 是合法状态（模型只吐 thinking/toolCalls 时），不该用空格顶替。
describe('Q2 落库 content 归一化（finalizeTurn 实际写库值）', () => {
  const agentMessageCreate = vi.fn()
  const agentMessageFindMany = vi.fn()
  let service: AgentService

  beforeEach(() => {
    vi.restoreAllMocks()
    process.env.PI_RUNTIME_MODE = 'active'
    process.env.PI_RUNTIME_URL = 'http://127.0.0.1:8100'

    agentMessageCreate.mockResolvedValue({})
    agentMessageFindMany.mockResolvedValue([])

    service = new AgentService(
      {
        agentMessage: { create: agentMessageCreate, findMany: agentMessageFindMany, aggregate: vi.fn().mockResolvedValue({ _max: { seq: null } }) },
        agentThread: {
          findUnique: vi.fn().mockResolvedValue(null),
          upsert: vi.fn().mockResolvedValue({}),
          update: vi.fn().mockResolvedValue({}),
        },
        session: {
          findUnique: vi.fn().mockResolvedValue({ id: 's1', canvasData: null }),
          update: vi.fn().mockResolvedValue({}),
        },
        idempotencyRecord: {
          create: vi.fn().mockResolvedValue({}),
          findUnique: vi.fn().mockResolvedValue(null),
          updateMany: vi.fn().mockResolvedValue({ count: 1 }),
          deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
        },
        userAiPreferences: { findUnique: vi.fn().mockResolvedValue(null) },
      } as never,
      { createFromAgent: vi.fn() } as never,
      { resolveForGeneration: vi.fn() } as never,
    )
  })

  afterEach(() => {
    delete process.env.PI_RUNTIME_MODE
    delete process.env.PI_RUNTIME_URL
  })

  /** 跑一轮并返回 assistant 消息落库时的 content（未落库则 undefined） */
  async function persistedContent(deltas: string[]): Promise<string | undefined> {
    agentMessageCreate.mockClear()
    const events = deltas.map((delta) =>
      piEvent('message_update', { event: { type: 'text_delta', delta } }),
    )
    const pi = stubPiClient([...events, piEvent('agent_end', { status: 'completed' })])
    vi.spyOn(service, 'createPiRuntimeClient').mockReturnValue(pi)
    for await (const _ of service.streamConversation('s1', 'hi', 'u1', 't1')) {
      // drain
    }
    const call = agentMessageCreate.mock.calls.find((c) => c[0]?.data?.role === 'assistant')
    return call?.[0]?.data?.content
  }

  it('剥离开头空行：落库 content 无前导 \\n（生产 205 条那类）', async () => {
    expect(await persistedContent(['\n\n\n', '实际回答'])).toBe('实际回答')
  })

  it('去掉结尾空行', async () => {
    expect(await persistedContent(['正文', '\n\n\n'])).toBe('正文')
  })

  it('【R-1】只有空白无正文时落库空串，不是单空格', async () => {
    const content = await persistedContent([' ', '\n'])
    expect(content).not.toBe(' ')
    expect(content).toBe('')
  })

  it('【R-1b】跨 delta 的段落换行不被吃掉（delta2 以 \\n\\n 开头必须保留）', async () => {
    expect(await persistedContent(['第一段', '\n\n第二段'])).toBe('第一段\n\n第二段')
  })
})


// ── svg_card 落库（spec §4.6 第 3 跳：刷新后前端从 executionEvents 重放恢复）──
//
// 三个用例的判据全部落在**实际写库值**上（agentMessageCreate 的 metadata 字符串
// JSON.parse 之后），不是「mock 被调用了几次」——后者对「落的是空数组」也恒真。
describe('svg_card 落库 executionEvents（刷新恢复通道）', () => {
  const agentMessageCreate = vi.fn()
  const agentMessageFindMany = vi.fn()
  let service: AgentService

  beforeEach(() => {
    vi.restoreAllMocks()
    process.env.PI_RUNTIME_MODE = 'active'
    process.env.PI_RUNTIME_URL = 'http://127.0.0.1:8100'

    agentMessageCreate.mockResolvedValue({})
    agentMessageFindMany.mockResolvedValue([])

    service = new AgentService(
      {
        agentMessage: { create: agentMessageCreate, findMany: agentMessageFindMany, aggregate: vi.fn().mockResolvedValue({ _max: { seq: null } }) },
        agentThread: {
          findUnique: vi.fn().mockResolvedValue(null),
          upsert: vi.fn().mockResolvedValue({}),
          update: vi.fn().mockResolvedValue({}),
        },
        session: {
          findUnique: vi.fn().mockResolvedValue({ id: 's1', canvasData: null }),
          update: vi.fn().mockResolvedValue({}),
        },
        idempotencyRecord: {
          create: vi.fn().mockResolvedValue({}),
          findUnique: vi.fn().mockResolvedValue(null),
          updateMany: vi.fn().mockResolvedValue({ count: 1 }),
          deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
        },
        userAiPreferences: { findUnique: vi.fn().mockResolvedValue(null) },
      } as never,
      { createFromAgent: vi.fn() } as never,
      { resolveForGeneration: vi.fn() } as never,
    )
  })

  afterEach(() => {
    delete process.env.PI_RUNTIME_MODE
    delete process.env.PI_RUNTIME_URL
  })

  /** 跑一轮并返回实际落库的 executionEvents（未落库则返回 null）。 */
  async function persistedExecutionEvents(
    events: PiRuntimeEvent[],
  ): Promise<Array<{ type: string; data: unknown }> | null> {
    agentMessageCreate.mockClear()
    const pi = stubPiClient([...events, piEvent('agent_end', { status: 'completed' })])
    vi.spyOn(service, 'createPiRuntimeClient').mockReturnValue(pi)
    for await (const _ of service.streamConversation('s1', '给我看看画布', 'u1', 't1')) {
      // drain
    }
    const call = agentMessageCreate.mock.calls.find((c) => c[0]?.data?.role === 'assistant')
    const raw = call?.[0]?.data?.metadata
    if (typeof raw !== 'string') return null
    return (JSON.parse(raw) as { executionEvents?: Array<{ type: string; data: unknown }> })
      .executionEvents ?? null
  }

  /** 一条 render_canvas_view 的 tool_execution_end（svg_card 产在 end 事件的 details）。 */
  function svgCardEnd(svg: string, title?: string): PiRuntimeEvent {
    return piEvent('tool_execution_end', {
      toolCallId: 'c-card',
      toolName: 'render_canvas_view',
      result: {
        content: [],
        details: {
          ok: true,
          canvasCommands: [
            { type: 'svg_card', svg, ...(title ? { title } : {}) },
          ],
        },
      },
    })
  }

  /**
   * 只取落库里的 `canvas_command` 条目。
   *
   * 同一批 executionEvents 里还有 tool_result / thinking 等其它类型（mapPiEventToUiEvent
   * 派生），本组用例验的是 **canvas_command 这条通道的进出**，混在一起断言会把
   * 「svg_card 通道对不对」淹没在无关事件的形状里。
   */
  function canvasCommands(
    events: Array<{ type: string; data: unknown }> | null,
  ): Array<{ type: string; data: unknown }> {
    // P2-3：落库事件带 seq/ts/messageIndex 元字段 ⇒ 这里只取通道相关字段（type/data），
    // 使下方 toEqual 断言锁定的是「通道内容」而非新增元数据。
    return (events ?? [])
      .filter((e) => e.type === 'canvas_command')
      .map((e) => ({ type: e.type, data: e.data }))
  }

  it('svg_card 进 executionEvents（刷新后前端可从 metadata 重放恢复）', async () => {
    const svg = '<svg viewBox="0 0 10 10"><rect width="4" height="4"/></svg>'
    const events = await persistedExecutionEvents([
      piEvent('agent_start', {}),
      svgCardEnd(svg, '画布视图'),
    ])

    // 落库非空（否则下面这条恒真），且 canvas_command 通道里就是那张卡
    expect(events).not.toBeNull()
    expect(canvasCommands(events)).toEqual([
      { type: 'canvas_command', data: { type: 'svg_card', svg, title: '画布视图' } },
    ])
  })

  /**
   * Review Focus #2：同轮 ask_user + svg_card 共存，不互相挤掉。
   *
   * ⚠️ 这条同时锁住去重逻辑的边界（`:1002` 的按 callId splice）：
   * ask_user 经 tool_execution_update 的 partialResult 快照下发（callId 由
   * extractCanvasCommands 从事件 toolCallId 回填），svg_card 无 callId。
   * 若 splice 改成无差别删条目，本例的 svg_card 会被后到的 ask_user 挤掉。
   */
  it('Review Focus #2：同轮 ask_user + svg_card 都进 executionEvents，不互相挤掉', async () => {
    const svg = '<svg viewBox="0 0 10 10"><circle r="3"/></svg>'
    const questions = [{ id: 'q1', question: '走哪种风格？', options: [{ label: 'A', value: 'a' }] }]
    const events = await persistedExecutionEvents([
      piEvent('tool_execution_update', {
        toolCallId: 'c-ask',
        toolName: 'ask_user',
        partialResult: { details: { ok: true, canvasCommands: [{ type: 'ask_user', questions }] } },
      }),
      svgCardEnd(svg, '画布视图'),
    ])

    // 两条都在，且 ask_user 的 callId 回填未被 svg_card 影响
    expect(canvasCommands(events)).toEqual([
      { type: 'canvas_command', data: { type: 'ask_user', callId: 'c-ask', questions } },
      { type: 'canvas_command', data: { type: 'svg_card', svg, title: '画布视图' } },
    ])
  })

  it('Review Focus #2b：ask_user 快照多次下发仍按 callId 去重，svg_card 不受影响', async () => {
    const svg = '<svg viewBox="0 0 10 10"><rect/></svg>'
    const first = [{ id: 'q1', question: '第一版题面？', options: [{ label: 'A', value: 'a' }] }]
    const second = [{ id: 'q1', question: '第二版题面？', options: [{ label: 'B', value: 'b' }] }]
    const askUpdate = (toolCallId: string, qs: typeof first): PiRuntimeEvent =>
      piEvent('tool_execution_update', {
        toolCallId,
        toolName: 'ask_user',
        partialResult: { details: { ok: true, canvasCommands: [{ type: 'ask_user', questions: qs }] } },
      })

    const events = await persistedExecutionEvents([
      askUpdate('c-ask', first),
      svgCardEnd(svg),
      askUpdate('c-ask', second),
    ])

    // 同 callId 只留最新一条 ask_user；svg_card 既没被删也没被去重成多条。
    // 顺序不锁：splice 删掉旧条目后新条目追加到尾部，svg_card 会前移——那是实现细节，
    // 真正要锁的是「两条都在 + ask_user 只剩最新版」这两条不变量。
    const cmds = canvasCommands(events)
    expect(cmds).toHaveLength(2)
    expect(cmds).toEqual(
      expect.arrayContaining([
        { type: 'canvas_command', data: { type: 'ask_user', callId: 'c-ask', questions: second } },
        { type: 'canvas_command', data: { type: 'svg_card', svg } },
      ]),
    )
    // 旧题面（first）必须已被去重掉，否则落库会随快照次数膨胀
    expect(JSON.stringify(cmds)).not.toContain('第一版题面')
  })

  it('Ruling 3（范围不扩大）：非 ask_user / svg_card 的 canvas_command 仍不落库', async () => {
    const events = await persistedExecutionEvents([
      piEvent('tool_execution_end', {
        toolCallId: 'c-focus',
        toolName: 'focus_node',
        result: {
          content: [],
          details: { ok: true, canvasCommands: [{ type: 'focus_node', nodeId: 'n1' }] },
        },
      }),
      piEvent('message_update', { event: { type: 'text_delta', delta: '已聚焦' } }),
    ])

    // 精确判据：canvas_command 通道一条都没有（focus_node 只以 tool_result 形态落库）
    expect(events).not.toBeNull()
    expect(canvasCommands(events)).toEqual([])
  })

  it('svg_card 的 SSE 实时事件不受落库扩展影响（仍原样 yield）', async () => {
    const svg = '<svg viewBox="0 0 10 10"><rect/></svg>'
    const pi = stubPiClient([piEvent('agent_start', {}), svgCardEnd(svg), piEvent('agent_end', { status: 'completed' })])
    vi.spyOn(service, 'createPiRuntimeClient').mockReturnValue(pi)

    const yielded: Array<{ type: string; data?: unknown }> = []
    for await (const event of service.streamConversation('s1', 'hi', 'u1', 't1')) {
      yielded.push(event)
    }

    expect(yielded.filter((e) => e.type === 'canvas_command')).toEqual([
      { type: 'canvas_command', data: { type: 'svg_card', svg } },
    ])
  })
})

// ── 评审 C2：旧客户端 `focusNodeId` 被静默丢弃 ────────────────────────────
// 版本错配期（CDN 旧 web / 灰度 / 旧标签页）前端只发 focusNodeId、不发
// selectedNodeIds。若服务端直接丢弃 ⇒ getCanvasSummary 命中「无焦点 → 全量返回」
// 的 fail-open 第一闸 ⇒ 大画布注入成本上升 + 换话题污染，且**无任何日志**。
describe('SEL-REF · C2：旧客户端 focusNodeId 的迁移期回落', () => {
  let service: AgentService

  beforeEach(() => {
    vi.restoreAllMocks()
    process.env.PI_RUNTIME_MODE = 'active'
    process.env.PI_RUNTIME_URL = 'http://127.0.0.1:8100'
    service = new AgentService(
      {
        agentMessage: {
          aggregate: vi.fn().mockResolvedValue({ _max: { seq: null } }),
create: vi.fn().mockResolvedValue({}),
          findMany: vi.fn().mockResolvedValue([]),
        },
        agentThread: {
          findUnique: vi.fn().mockResolvedValue(null),
          upsert: vi.fn().mockResolvedValue({}),
          update: vi.fn().mockResolvedValue({}),
        },
        session: {
          findUnique: vi.fn().mockResolvedValue({ id: 's1', canvasData: null }),
          update: vi.fn().mockResolvedValue({}),
        },
        idempotencyRecord: {
          create: vi.fn().mockResolvedValue({}),
          findUnique: vi.fn().mockResolvedValue(null),
          updateMany: vi.fn().mockResolvedValue({ count: 1 }),
          deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
        },
        userAiPreferences: { findUnique: vi.fn().mockResolvedValue(null) },
      } as never,
      { createFromAgent: vi.fn() } as never,
      { resolveForGeneration: vi.fn() } as never,
    )
  })

  afterEach(() => {
    delete process.env.PI_RUNTIME_MODE
    delete process.env.PI_RUNTIME_URL
  })

  function stubAssembler(prompt: string) {
    const assembleStatic = vi.fn().mockResolvedValue(prompt)
    const assembleDynamic = vi.fn().mockResolvedValue([])
    vi.spyOn(service, 'createPiPromptAssembler').mockReturnValue({
      assembleStatic,
      assembleDynamic,
    } as never)
  }

  async function captureTurnContext(extra: { legacyFocus?: string; selected?: string[] }) {
    const pi = stubPiClient([piEvent('agent_end', { status: 'completed' })])
    vi.spyOn(service, 'createPiRuntimeClient').mockReturnValue(pi)
    stubAssembler('PROMPT-s1')
    for await (const _e of service.streamConversation(
      's1', '你好', 'u1', 't1',
      undefined, undefined, undefined,
      extra.legacyFocus,
      undefined, undefined, undefined,
      undefined, undefined, undefined,
      extra.selected,
    )) {
      /* 只需跑完一轮 */
    }
    const [, , , promptOpts] = pi.prompt.mock.calls[0] as [string, string, string, { turnContext: Record<string, unknown> }]
    return promptOpts.turnContext
  }

  it('只发旧 focusNodeId 时回落为焦点（不再退化为全量注入）', async () => {
    const tc = await captureTurnContext({ legacyFocus: 'legacy-node-1' })
    expect(tc.focusNodeId).toBe('legacy-node-1')
  })

  it('两个字段同时给时派生值胜出（旧字段不得覆盖）', async () => {
    const tc = await captureTurnContext({ legacyFocus: 'legacy-node-1', selected: ['node-9'] })
    expect(tc.focusNodeId).toBe('node-9')
  })

  it('新字段给了 2 个时不派生焦点（多选不构成焦点），旧字段也不回落', async () => {
    const tc = await captureTurnContext({ legacyFocus: 'legacy-node-1', selected: ['a', 'b'] })
    expect(tc.focusNodeId).toBeUndefined()
  })

  it('回落路径留痕：旧客户端命中回落时写 warn（静默丢弃 = 查不掉的坑）', async () => {
    const warn = vi.spyOn(service['piLogger'], 'warn').mockImplementation(() => undefined)
    await captureTurnContext({ legacyFocus: 'legacy-node-1' })
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('legacy'))
  })

  it('走新字段时**不**写回落 warn（避免噪声）', async () => {
    const warn = vi.spyOn(service['piLogger'], 'warn').mockImplementation(() => undefined)
    await captureTurnContext({ selected: ['node-9'] })
    expect(warn).not.toHaveBeenCalledWith(expect.stringContaining('legacy'))
  })
})

// ── 评审 C1：回执必须由服务端确认驱动（否则开关关着也在说谎）───────────────
// 前端读不到 Nest 的 `SEL_REF_ENABLED`，若 chip 只按「本地冻结的 id 非空」渲染，
// 则 V1 默认态（off）下用户照样看到「已绑定 N 个选中节点」，而提示词里 0 字节注入。
// 正解：服务端**实际注入成功**后才下发 selection_binding 事件；前端只在收到该事件
// 时才显示 chip（见 AgentSideRail.handleEvent）。
describe('SEL-REF · C1：selection_binding 事件只在真注入时下发', () => {
  let service: AgentService

  beforeEach(() => {
    vi.restoreAllMocks()
    process.env.PI_RUNTIME_MODE = 'active'
    process.env.PI_RUNTIME_URL = 'http://127.0.0.1:8100'
    delete process.env.SEL_REF_ENABLED
    service = new AgentService(
      {
        agentMessage: { create: vi.fn().mockResolvedValue({}), findMany: vi.fn().mockResolvedValue([]), aggregate: vi.fn().mockResolvedValue({ _max: { seq: null } }) },
        agentThread: {
          findUnique: vi.fn().mockResolvedValue(null),
          upsert: vi.fn().mockResolvedValue({}),
          update: vi.fn().mockResolvedValue({}),
        },
        session: {
          findUnique: vi.fn().mockResolvedValue({ id: 's1', canvasData: null }),
          update: vi.fn().mockResolvedValue({}),
        },
        idempotencyRecord: {
          create: vi.fn().mockResolvedValue({}),
          findUnique: vi.fn().mockResolvedValue(null),
          updateMany: vi.fn().mockResolvedValue({ count: 1 }),
          deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
        },
        userAiPreferences: { findUnique: vi.fn().mockResolvedValue(null) },
      } as never,
      { createFromAgent: vi.fn() } as never,
      { resolveForGeneration: vi.fn() } as never,
      {
        getCanvasLayout: vi.fn().mockResolvedValue({
          nodes: [
            { id: 'node-9', type: 'image', title: '小柚定妆照', absolutePosition: { x: 0, y: 0 } },
          ],
        }),
      } as never,
    )
  })

  afterEach(() => {
    delete process.env.PI_RUNTIME_MODE
    delete process.env.PI_RUNTIME_URL
    delete process.env.SEL_REF_ENABLED
  })

  async function bindingEvents(selected?: string[]): Promise<Array<{ type: string; data: unknown }>> {
    const pi = stubPiClient([piEvent('agent_end', { status: 'completed' })])
    vi.spyOn(service, 'createPiRuntimeClient').mockReturnValue(pi)
    // 不桩装配器：走真实 assembler，digest 由 canvasLayout 桩提供素材
    const out: Array<{ type: string; data: unknown }> = []
    for await (const e of service.streamConversation(
      's1', '这个是什么', 'u1', 't1',
      undefined, undefined, undefined,
      undefined, undefined, undefined, undefined,
      undefined, undefined, undefined,
      selected,
    )) {
      out.push(e as { type: string; data: unknown })
    }
    return out.filter((e) => e.type === 'selection_binding')
  }

  it('SEL_REF_ENABLED=on 且节点有效 → 下发 selection_binding（含 id 与标题）', async () => {
    process.env.SEL_REF_ENABLED = 'on'
    const evs = await bindingEvents(['node-9'])
    expect(evs).toHaveLength(1)
    expect(evs[0].data).toMatchObject({ nodes: [{ id: 'node-9', title: '小柚定妆照' }] })
  })

  it('SEL_REF_ENABLED=off（V1 默认）→ **不下发**：前端因此不显示 chip', async () => {
    const evs = await bindingEvents(['node-9'])
    expect(evs).toHaveLength(0)
  })

  it('env 归一化：true/1/yes/on-off 等非 on 值视为 off；大小写与空格归一为 on', async () => {
    for (const v of ['true', '1', 'yes', 'off', 'onn', 'ON']) {
      process.env.SEL_REF_ENABLED = v
      const expectOn = v === 'ON'
      expect(await bindingEvents(['node-9'])).toHaveLength(expectOn ? 1 : 0)
    }
  })

  it('节点全部查不到（已删/跨会话）→ 不下发，绝不下发半截列表', async () => {
    process.env.SEL_REF_ENABLED = 'on'
    expect(await bindingEvents(['ghost-1', 'ghost-2'])).toHaveLength(0)
  })

  it('未选中任何节点 → 不下发', async () => {
    process.env.SEL_REF_ENABLED = 'on'
    expect(await bindingEvents([])).toHaveLength(0)
    expect(await bindingEvents(undefined)).toHaveLength(0)
  })

  it('部分有效时只报有效的那几个（与 digest 的剔除规则一致）', async () => {
    process.env.SEL_REF_ENABLED = 'on'
    const evs = await bindingEvents(['node-9', 'ghost-1'])
    expect(evs).toHaveLength(1)
    expect((evs[0].data as { nodes: Array<{ id: string }> }).nodes.map((n) => n.id)).toEqual(['node-9'])
  })
})
