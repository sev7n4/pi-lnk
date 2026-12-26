/**
 * L2-D：服务端配额墙换模型推荐（纯函数，复用 shared/recommendRetryModel 判定内核）。
 *
 * 只做数据源拼装：把平台渠道 models JSON + 用户健康投影行组装成
 * RetryModelCandidate[]，交给 shared 纯函数排榜；⛔ 不重写排序/排除规则。
 * 当前平台渠道只有 1 个文本模型时返回 null（诚实零候选，前端不渲染按钮）。
 */
import {
	PLATFORM_CHANNEL_ID,
	encodeChannelModel,
	recommendRetryModel,
	type ModelCapability,
	type RetryCandidateAvailability,
} from '@lnkpi/shared'
import type { ModelHealthSummaryRow } from '@lnkpi/shared/modelHealth'

export interface QuotaRetryAlternative {
	modelKey: string
	displayName: string
	reason: string
}

export function recommendQuotaRetryModel(input: {
	/** 失败模型 ref（`platform::<model>` 或裸名）。 */
	failedModel: string | null | undefined
	platformModels: readonly { name?: string; capability?: string; availability?: string }[]
	healthRows?: readonly ModelHealthSummaryRow[]
	capability?: ModelCapability
	/** L3-B：冷却表查询端口（只读取既有事实，不新造冷却逻辑）。 */
	cooldownUntilOf?: (modelKey: string) => number | undefined
	now?: number
}): QuotaRetryAlternative | null {
	const failed = input.failedModel?.trim()
	if (!failed) return null
	const capability = input.capability ?? 'text'
	const candidates = input.platformModels
		.filter((m) => typeof m.name === 'string' && m.name.trim() !== '')
		.filter((m) => !m.capability || m.capability === capability)
		.map((m) => {
			const modelKey = encodeChannelModel(PLATFORM_CHANNEL_ID, m.name!.trim())
			const availability: RetryCandidateAvailability =
				m.availability === 'unavailable' ? 'unavailable' : 'unknown'
			const row = input.healthRows?.find(
				(r) => r.model === m.name!.trim() && r.channelId === PLATFORM_CHANNEL_ID,
			)
			return {
				modelKey,
				displayName: m.name!.trim(),
				availability,
				successRate: row?.successRate ?? null,
				capability,
				cooldownUntil: input.cooldownUntilOf?.(modelKey),
			}
		})
	const rec = recommendRetryModel({
		failedModelKey: failed,
		capability,
		candidates,
		...(input.now !== undefined ? { now: input.now } : {}),
	})
	if (!rec) return null
	return {
		modelKey: rec.modelKey,
		displayName: candidates.find((c) => c.modelKey === rec.modelKey)?.displayName ?? rec.modelKey,
		reason: rec.reason,
	}
}
