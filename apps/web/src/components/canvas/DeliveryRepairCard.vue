<script setup lang="ts">
/**
 * A2-3 · 交付事务「修复项卡片」。
 *
 * ⭐⭐ **卡片只渲染「服务端真能兑现」的选项**（`options` 已由 `useDeliveryHandoff`
 * 按服务端同款白名单过滤）⇒ **每个按钮点了都有结果** ⇒ 消灭「点了没反应」。
 *
 * ⚠️ **交回件必须显示「已自动尝试的事实」**（`autoTried`）—— 用户有权知道系统
 * 在把选择权交给他之前已经自动试过什么（否则像是「第一次就失败」）。
 */
import { ref } from 'vue'
import type { RepairHandoff, RepairOption } from '@lnkpi/shared'
import { canvasApi } from '@/services/canvas-api'

const props = defineProps<{
	sessionId: string
	nodeId: string
	handoff: RepairHandoff
	options: RepairOption[]
}>()

const emit = defineEmits<{
	done: [choiceKind: string]
	failed: [reason: string]
}>()

/** 步骤键 → 中文（用户不看内部键名）。 */
const STEP_LABELS: Record<string, string> = {
	generate: '生成素材',
	timeline: '构建时间线',
	trim: '裁剪',
	render: '渲染成片',
}

/** 失败原因码 → 用户可读提示（**不给「操作失败」这种空话**）。 */
const REASON_TEXT: Record<string, string> = {
	option_not_executable: '该修复方式当前没有可执行路径，请选择其他方式',
	option_not_in_handoff: '该修复方式已失效，请刷新页面后重试',
	not_awaiting_user: '该交付已被处理，无需再次操作',
	not_rearmable: '该交付当前不接受手动修复',
	no_handoff: '没有找到待处理的修复项，请刷新页面',
	step_not_found: '失败步骤已不存在，请刷新页面',
	step_not_failed: '该步骤已不在失败态，请刷新页面',
	plan_changed: '计划已变更，需要重新确认后才能继续',
	canvas_write_failed: '写入画布失败，请稍后重试',
}

const busy = ref('')
const errorText = ref('')

function extractReason(err: unknown): string {
	const data = (err as { response?: { data?: { data?: { reason?: string } } } })?.response?.data
	const reason = data?.data?.reason
	return typeof reason === 'string' && reason ? reason : 'unknown'
}

async function choose(option: RepairOption) {
	if (busy.value) return
	busy.value = option.kind
	errorText.value = ''
	try {
		await canvasApi.rearmDeliveryExecution(props.sessionId, props.nodeId, option.kind)
		busy.value = ''
		emit('done', option.kind)
	} catch (err) {
		busy.value = ''
		const reason = extractReason(err)
		errorText.value = REASON_TEXT[reason] ?? '操作失败，请稍后重试'
		emit('failed', reason)
	}
}
</script>

<template>
	<div class="repair-card" data-test="delivery-repair-card">
		<div class="rc-head">
			<span class="rc-title">交付需要你处理</span>
			<span class="rc-step">{{ STEP_LABELS[handoff.stepKey] ?? handoff.stepKey }}失败</span>
		</div>

		<p class="rc-reason" data-test="delivery-repair-reason">{{ handoff.failureReason }}</p>

		<ul v-if="handoff.autoTried.length" class="rc-tried" data-test="delivery-repair-autotried">
			<li v-for="(t, i) in handoff.autoTried" :key="i">
				已自动尝试 {{ t.attempt }} 次：{{ t.action }}（{{ t.result === 'succeeded' ? '成功' : '失败' }}）
			</li>
		</ul>

		<div v-if="options.length" class="rc-options">
			<button
				v-for="opt in options"
				:key="opt.kind"
				type="button"
				class="rc-option"
				:disabled="busy !== ''"
				:data-test="`delivery-repair-option-${opt.kind}`"
				@click="choose(opt)"
			>
				<span class="rc-option-label">{{ opt.label }}</span>
				<span class="rc-option-meta">
					<span>{{ opt.estimatedDuration || '时长待定' }}</span>
					<span>·</span>
					<span>{{ opt.expectedArtifact || '产出待定' }}</span>
				</span>
				<span v-if="busy === opt.kind" class="rc-option-meta">处理中…</span>
			</button>
		</div>
		<p v-else class="rc-empty" data-test="delivery-repair-empty">
			暂无可自动执行的修复方式，请联系支持或手动调整画布。
		</p>

		<p v-if="errorText" class="rc-error" data-test="delivery-repair-error">{{ errorText }}</p>
	</div>
</template>

<style scoped>
.repair-card {
	padding: 10px 12px;
	border: 1px solid var(--lnk-border-subtle);
	border-radius: var(--lnk-radius-sm);
	background: var(--lnk-surface-sunken);
	display: flex;
	flex-direction: column;
	gap: 6px;
}
.rc-head {
	display: flex;
	align-items: center;
	gap: 8px;
}
.rc-title {
	font-size: var(--lnk-text-sm);
	font-weight: var(--lnk-weight-semibold);
	color: var(--lnk-text-primary);
}
.rc-step {
	font-size: var(--lnk-text-xs);
	color: var(--lnk-text-muted);
	margin-left: auto;
}
.rc-reason {
	margin: 0;
	font-size: var(--lnk-text-xs);
	color: var(--lnk-text-primary);
	word-break: break-all;
}
.rc-tried {
	margin: 0;
	padding: 0;
	list-style: none;
	display: flex;
	flex-direction: column;
	gap: 2px;
	font-size: var(--lnk-text-xs);
	color: var(--lnk-text-muted);
}
.rc-options {
	display: flex;
	flex-direction: column;
	gap: 6px;
}
.rc-option {
	display: flex;
	flex-direction: column;
	gap: 2px;
	padding: 6px 8px;
	border: 1px solid var(--lnk-border-subtle);
	border-radius: var(--lnk-radius-sm);
	background: var(--lnk-surface-raised, var(--lnk-surface-sunken));
	cursor: pointer;
	text-align: left;
}
.rc-option:disabled {
	cursor: default;
	opacity: 0.6;
}
.rc-option-label {
	font-size: var(--lnk-text-xs);
	font-weight: var(--lnk-weight-semibold);
	color: var(--lnk-text-primary);
}
.rc-option-meta {
	font-size: var(--lnk-text-xs);
	color: var(--lnk-text-muted);
}
.rc-empty,
.rc-error {
	margin: 0;
	font-size: var(--lnk-text-xs);
}
.rc-empty {
	color: var(--lnk-text-muted);
}
.rc-error {
	color: var(--lnk-danger, #d9534f);
}
</style>
