/**
 * P2-c：D2 单据 profile 透传测试（spec 2027-01-01-p2c-writer-subrun-continuity §3.3）。
 * spawn 帧 args.profile ∈ {explore, writer} 落库；非法/缺省 ⇒ null（零回归：既有字段不变）。
 */
import { describe, expect, it } from 'vitest'
import { SubagentTaskService } from './subagent-task.service'

function makeService() {
	const created: Array<Record<string, unknown>> = []
	const service = new SubagentTaskService({
		subagentTask: {
			findUnique: async () => null,
			create: async ({ data }: { data: Record<string, unknown> }) => {
				created.push(data)
				return data
			},
		},
	} as never)
	return { service, created }
}

function spawnFrame(args: Record<string, unknown>) {
	return {
		type: 'tool_call',
		data: { toolCallId: 'call-1', toolName: 'spawn_subagent', args },
	}
}

describe('subagent-task profile 透传（P2-c §3.3）', () => {
	it('spawn 帧 args.profile=writer ⇒ openTask 落 profile=writer', async () => {
		const { service, created } = makeService()
		service.onTraceEvent(spawnFrame({ task: '写 EP01', profile: 'writer' }), {
			threadId: 't1',
			runId: 'r1',
		})
		await new Promise((r) => setTimeout(r, 0))
		expect(created).toHaveLength(1)
		expect(created[0]!.profile).toBe('writer')
	})

	it('args.profile=explore ⇒ 落 profile=explore（显式可观测）', async () => {
		const { service, created } = makeService()
		service.onTraceEvent(spawnFrame({ task: '调研', profile: 'explore' }), { threadId: 't1' })
		await new Promise((r) => setTimeout(r, 0))
		expect(created[0]!.profile).toBe('explore')
	})

	it('args 无 profile（旧形态帧）⇒ profile=null（零回归）', async () => {
		const { service, created } = makeService()
		service.onTraceEvent(spawnFrame({ task: '调研' }), { threadId: 't1' })
		await new Promise((r) => setTimeout(r, 0))
		expect(created[0]!.profile).toBeNull()
	})

	it('args.profile 非法值 ⇒ profile=null（fail-closed 落 null，不落脏值）', async () => {
		const { service, created } = makeService()
		service.onTraceEvent(spawnFrame({ task: 'x', profile: 'boss' }), { threadId: 't1' })
		await new Promise((r) => setTimeout(r, 0))
		expect(created[0]!.profile).toBeNull()
	})

	it('P2-c.2：args.profile=storyboard ⇒ 落 profile=storyboard', async () => {
		const { service, created } = makeService()
		service.onTraceEvent(spawnFrame({ task: '出 EP01 分镜表', profile: 'storyboard' }), {
			threadId: 't1',
			runId: 'r1',
		})
		await new Promise((r) => setTimeout(r, 0))
		expect(created).toHaveLength(1)
		expect(created[0]!.profile).toBe('storyboard')
	})
})
