/**
 * S6 切片确定性编译器：镜头表 → `DeliveryPlan.clips[]`（spec §5.2 / §8.3 / AC-4 / AC-5）。
 *
 * 第一原则：
 * - 等价物接线：调用既有 `validateStoryboardTable`（Σbeat == 时长、区间覆盖、分组连续）
 *   与 `validateDeliveryPlan` / `deliveryPlanDigest`，`duration.max` 取
 *   `resolveVideoModelCapabilities(modelKey, gatewayModelId).maxDuration` 真值，不硬编码秒数；
 * - 禁造数：`nodeId` 必须命中真实画布节点 `assets[].id`，缺失整链拒绝，绝不生成占位 id；
 * - 零模型自由发挥：同一输入必产出同一 `DeliveryPlan`（digest 稳定）。
 */
import type { TimelineExport } from './canvas/videoTimeline'
import {
	DELIVERY_PLAN_VERSION,
	validateDeliveryPlan,
	type DeliveryClip,
	type DeliveryPlan,
} from './deliveryPlan'
import {
	validateStoryboardTable,
	type StoryboardTableVerdict,
	type StoryboardShotRow,
} from './storyboardBeatContract'
import { resolveVideoModelCapabilities } from './videoModelCapabilities'

export interface StoryboardAssetNode {
	id: string
	type: string
	data?: Record<string, unknown>
}

export interface StoryboardToClipsInput {
	storyboardTable: string
	/** 真实画布节点全集：每个 clip 的 nodeId 必须命中其中 id */
	assets: readonly StoryboardAssetNode[]
	/** 分组键（V01）/ 裸镜键（S03）→ 真实画布节点 id 的显式绑定 */
	nodeBindings?: Readonly<Record<string, string>>
	/** 目标模型 key（用于 duration.max 真值） */
	modelKey: string
	gatewayModelId?: string
	/** 显式能力上限（不传则查 resolveVideoModelCapabilities） */
	maxDuration?: number
	/** timeline.export 六字段真值，缺失或非法 ⇒ 拒绝 */
	timelineExport: TimelineExport
	goal?: string
}

export type StoryboardToClipsResult =
	| { ok: true; plan: DeliveryPlan; verdict: StoryboardTableVerdict }
	| { ok: false; errors: string[] }

function formatBeats(beats: StoryboardShotRow['beats']): string[] {
	return beats.map((b) => `[${b.startSec}-${b.endSec}s] ${b.action}`)
}

/** 显式绑定优先，其次读真实节点的 data.shotId / videoNodeId / storyboardRef。 */
function resolveNodeId(
	key: string,
	bindings: Readonly<Record<string, string>> | undefined,
	assets: readonly StoryboardAssetNode[],
	assetIds: Set<string>,
): string | undefined {
	const bound = bindings?.[key]
	if (bound !== undefined) return assetIds.has(bound) ? bound : undefined
	for (const asset of assets) {
		const data = asset.data ?? {}
		if (data.shotId === key || data.videoNodeId === key || data.storyboardRef === key) {
			return asset.id
		}
	}
	return undefined
}

/**
 * 按镜头表行序产出可执行单元：
 * - `Vxx` 分组的第一行合并该组全部连续镜为一个 clip（时长/beats 取 verdict.groups 全局偏移口径）；
 * - 裸 `Sxx` 一行一个 clip。
 */
function buildUnits(verdict: StoryboardTableVerdict): Array<{ key: string; durationSec: number; beats: string[] }> {
	const groupByFirstRow = new Map<number, (typeof verdict.groups)[number]>()
	for (const g of verdict.groups) {
		const first = verdict.rows.find((r) => r.shotId === g.shotIds[0])
		if (first) groupByFirstRow.set(first.lineNumber, g)
	}
	const units: Array<{ key: string; durationSec: number; beats: string[] }> = []
	for (const row of verdict.rows) {
		const group = groupByFirstRow.get(row.lineNumber)
		if (group) {
			units.push({ key: group.videoNodeId, durationSec: group.duration, beats: formatBeats(group.beats) })
		} else if (!row.videoNodeId) {
			units.push({ key: row.shotId, durationSec: row.duration, beats: formatBeats(row.beats) })
		}
	}
	return units
}

export function storyboardToClips(input: StoryboardToClipsInput): StoryboardToClipsResult {
	const errors: string[] = []
	const capabilities = resolveVideoModelCapabilities(input.modelKey, input.gatewayModelId)
	const maxDuration = input.maxDuration ?? capabilities.maxDuration
	const verdict = validateStoryboardTable(input.storyboardTable, { maxDuration })
	if (!verdict.ok) return { ok: false, errors: verdict.errors }
	if (!verdict.rows.length) return { ok: false, errors: ['empty_storyboard_table'] }

	const assetIds = new Set(input.assets.map((a) => a.id))
	const units = buildUnits(verdict)
	const clips: DeliveryClip[] = []
	const usedNodes = new Set<string>()
	for (const unit of units) {
		const bound = input.nodeBindings?.[unit.key]
		if (bound !== undefined && !assetIds.has(bound)) {
			errors.push(`unknown_node_id:${bound}`)
			continue
		}
		const nodeId = resolveNodeId(unit.key, input.nodeBindings, input.assets, assetIds)
		if (!nodeId) {
			errors.push(`unknown_node_id:${unit.key}`)
			continue
		}
		if (usedNodes.has(nodeId)) {
			errors.push(`duplicate_node_binding:${nodeId}`)
			continue
		}
		usedNodes.add(nodeId)
		clips.push({
			role: unit.key,
			durationSec: unit.durationSec,
			beats: unit.beats,
			modelKey: input.modelKey,
			nodeId,
			audio: 'none',
		})
	}
	if (errors.length) return { ok: false, errors }

	const goal = input.goal?.trim() || '剧情七步链路交付计划'
	const plan: DeliveryPlan = {
		version: DELIVERY_PLAN_VERSION,
		kind: clips.length > 1 ? 'complex' : 'simple',
		goal,
		confirmKind: 'execution',
		preflight: { checks: [] },
		clips,
		timeline: {
			title: goal,
			sourceNodeIds: clips.map((c) => c.nodeId!),
			export: input.timelineExport,
		},
		budget: { estimatedSeconds: clips.reduce((acc, c) => acc + c.durationSec, 0) },
		repairPolicy: 'auto_then_ask',
	}
	const checked = validateDeliveryPlan(plan)
	if (!checked.ok) return { ok: false, errors: [checked.reason] }
	return { ok: true, plan: checked.plan, verdict }
}
