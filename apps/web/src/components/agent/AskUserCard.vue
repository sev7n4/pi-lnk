<script setup lang="ts">
import { computed, nextTick, ref } from 'vue'
import type { PlanChangeSet } from '@lnkpi/shared'
/**
 * ask_user 选项卡组件（spec 2026-10-28-askuser-card-visual-refinement，承接 2026-10-28-askuser-mobile-multi-question-redesign T0-T2）：
 * - 交互契约不变：单题卡点选即提交（B-6）/ 多题卡分页单题推进（T1）/ 答满自动提交（S3）/
 *   「提交已答部分」逃生（T2）/ cancel 通道（S5）。wire 契约不变：只 POST answers，未答隐式 skipped。
 * - 视觉重制（Apple 式收敛 × 墨流令牌）：选项 chip → 全宽触控行（44px），选中=翻面 + accent 对勾；
 *   「跳过」上收题头右上；「其他」收进选项列表末位（点选原地展开输入，回车即提交）；
 *   「提交已答部分 / 改用文字描述」降级为底部静默链接区。多题卡进度改分段条。
 * - 行为增强：单选答后自动推进到下一未答题（修改已答题不推进，防误跳）；
 *   multiSelect 的「其他」文本进已选集合（修复旧实现写入单选暂存位被静默丢弃的缺陷）。
 * - 样式只消费 --lnk-* L2/L3 令牌（暗/亮主题自适应；design-token.test.ts 成对性守卫）。
 * - D2 更强版 + D3（本回合）：增强版方案A——选项前缀去掉冗余的空心 ○/□，只留序号 1..n；
 *   单/多类型信号由题干 .ask-cardinality 标签承载，选中态由卡片描边 + 末尾 accent 徽标承载，
 *   且末尾徽标形状随题型对齐（单选=圆形勾 / 多选=圆角方形☑），「圆=单选族、方=多选族」三层自洽。
 *   6 态契约齐备：hover/active/focus-visible(2px border-focus 外环)/disabled（显式 text-disabled，不用 opacity）。
 *   动效只动 transform/opacity，prefers-reduced-motion 强制静止。
 *   零第三方图标：对勾为内联 SVG（24 网格）。
 * AskUserQuestion 结构与 pi-events.ts 同构（内联避免跨包 import server 类型）。
 */
interface AskUserQuestion {
	id: string
	question: string
	options: { label: string; value: string }[]
	plan?: { summary: string; explanation?: string; steps: { content: string; activeForm?: string }[]; assumptions?: string[]; scope?: { inScope: string[]; outOfScope: string[] }; changes?: PlanChangeSet }
	multiSelect?: boolean
	allowOther?: boolean
	intent?: 'script_freeze'
}

interface Props {
	questions: AskUserQuestion[]
}
const props = defineProps<Props>()
const emit = defineEmits<{
	submit: [payload: { answers: Record<string, string[]>; skipped?: string[] }]
	cancel: []
}>()

const otherText = ref<Record<string, string>>({})
/** 「其他」行的展开态：点「其他…」行原地展开输入（chip 化，与选项同视觉同通道） */
const otherEditing = ref<Record<string, boolean>>({})
const otherInputEl = ref<HTMLInputElement | null>(null)
const multiSelected = ref<Record<string, string[]>>({})
/** 单选暂存：多题卡点选不即发；单题卡点选即发（B-6 主路径低摩擦） */
const singleSelected = ref<Record<string, string>>({})
const skipped = ref<Set<string>>(new Set())
/** T1 分页游标：仅多题卡使用；单题卡恒显示唯一题 */
const currentIndex = ref(0)

const isMulti = computed(() => props.questions.length > 1)
const current = computed(() => props.questions[currentIndex.value] ?? props.questions[0])

/** D2：承诺变更集的统计与逐条明细（权威校验后的服务端签发 id，只读展示） */
const planChangeView = computed(() => {
	const changes = current.value?.plan?.changes
	if (!changes?.length) return null
	const counts = { addNode: 0, updateNode: 0, removeNode: 0, addEdge: 0, removeEdge: 0 }
	const lines: Array<{ label: string; detail: string }> = []
	const titleOf = (data?: Record<string, unknown>) =>
		typeof data?.title === 'string' ? data.title : ''
	for (const a of changes) {
		const p = a.payload
		if (a.type === 'add_node') {
			counts.addNode += 1
			lines.push({ label: '新增节点', detail: [p.nodeType, titleOf(p.data)].filter(Boolean).join(' · ') })
		} else if (a.type === 'update_node') {
			counts.updateNode += 1
			lines.push({ label: '修改节点', detail: [p.id, titleOf(p.data)].filter(Boolean).join(' · ') })
		} else if (a.type === 'remove_node') {
			counts.removeNode += 1
			lines.push({ label: '删除节点', detail: p.id ?? '' })
		} else if (a.type === 'add_edge') {
			counts.addEdge += 1
			lines.push({ label: '新增连线', detail: `${p.source ?? ''} → ${p.target ?? ''}` })
		} else if (a.type === 'remove_edge') {
			counts.removeEdge += 1
			lines.push({ label: '删除连线', detail: `${p.source ?? ''} → ${p.target ?? ''}`.replace(/ → $/, '') || (p.id ?? '') })
		}
	}
	const nodeParts = [
		counts.addNode ? `新增 ${counts.addNode}` : '',
		counts.updateNode ? `修改 ${counts.updateNode}` : '',
		counts.removeNode ? `删除 ${counts.removeNode}` : '',
	].filter(Boolean)
	const edgeParts = [
		counts.addEdge ? `新增 ${counts.addEdge}` : '',
		counts.removeEdge ? `删除 ${counts.removeEdge}` : '',
	].filter(Boolean)
	const summary = [
		nodeParts.length ? `节点 ${nodeParts.join(' / ')}` : '',
		edgeParts.length ? `连线 ${edgeParts.join(' / ')}` : '',
	].filter(Boolean).join(' · ')
	return { summary, lines }
})

const answeredCount = computed(() =>
	props.questions.filter(
		(q) =>
			skipped.value.has(q.id) ||
			singleSelected.value[q.id] ||
			(multiSelected.value[q.id]?.length ?? 0) > 0,
	).length,
)

/** 当前题是否已答（驱动「下一题 ✓」反馈） */
const currentAnswered = computed(() => isAnswered(current.value))

function isAnswered(q: AskUserQuestion) {
	if (skipped.value.has(q.id)) return false
	if (q.multiSelect) return (multiSelected.value[q.id]?.length ?? 0) > 0
	return !!singleSelected.value[q.id]
}

/** T1 收集当前所有已作答（跳过的题不进 answers，未答隐式 skipped，wire 契约不变） */
function collectAnswers(): Record<string, string[]> {
	const answers: Record<string, string[]> = {}
	for (const q of props.questions) {
		if (skipped.value.has(q.id)) continue
		const v = multiSelected.value[q.id] ?? (singleSelected.value[q.id] ? [singleSelected.value[q.id]] : [])
		if (v.length) answers[q.id] = v
	}
	return answers
}

function doSubmit() {
	const answers = collectAnswers()
	emit('submit', { answers, ...(skipped.value.size ? { skipped: [...skipped.value] } : {}) })
}

/** T2 逃生：已答 A<N 时显式交还已答部分，其余隐式 skipped。不依赖 30min 超时 */
function submitPartial() {
	if (answeredCount.value === 0) return
	doSubmit()
}

function goPrev() {
	if (currentIndex.value > 0) currentIndex.value -= 1
}
function goNext() {
	if (currentIndex.value < props.questions.length - 1) currentIndex.value += 1
}

/** 答后自动推进：前进到下一个未答且未跳过的题（环绕查找）；全部已答/已跳过则留原地 */
function advanceToNextUnanswered() {
	const n = props.questions.length
	for (let step = 1; step < n; step++) {
		const i = (currentIndex.value + step) % n
		const q = props.questions[i]
		if (!skipped.value.has(q.id) && !isAnswered(q)) {
			currentIndex.value = i
			return
		}
	}
}

function isSelected(qid: string, value: string) {
	return multiSelected.value[qid]?.includes(value) ?? false
}
function toggleMulti(q: AskUserQuestion, value: string) {
	const prev = multiSelected.value[q.id] ?? []
	multiSelected.value[q.id] = prev.includes(value)
		? prev.filter((v) => v !== value)
		: [...prev, value]
}
function confirmMulti() {
	// 多题卡 multiSelect 确认后：答满自动提交（S3），否则推进到下一未答题
	if (props.questions.length === 1) {
		doSubmit()
		return
	}
	if (answeredCount.value === props.questions.length) {
		doSubmit()
		return
	}
	advanceToNextUnanswered()
}
function pick(q: AskUserQuestion, value: string) {
	if (q.multiSelect) {
		toggleMulti(q, value)
		return
	}
	if (props.questions.length === 1) {
		emit('submit', { answers: { [q.id]: [value] } })
		return
	}
	// 修改已答题 = 原地改选，不自动推进（防误跳）；首答才推进
	const wasAnswered = !!singleSelected.value[q.id]
	singleSelected.value[q.id] = value
	if (answeredCount.value === props.questions.length) {
		doSubmit()
		return
	}
	if (!wasAnswered) advanceToNextUnanswered()
}
function skip(q: AskUserQuestion) {
	skipped.value.add(q.id)
	// 单题卡 tryAutoSubmit 不适用（无「答满补齐」路径）→ 直接提交全 skipped，
	// 否则 skip 后卡片挂死只能等超时（fix round 1 Finding 1）
	if (props.questions.length === 1) {
		doSubmit()
		return
	}
	if (answeredCount.value === props.questions.length) {
		doSubmit()
		return
	}
	advanceToNextUnanswered()
}
function unskip(q: AskUserQuestion) {
	skipped.value.delete(q.id)
}
function startOther(q: AskUserQuestion) {
	// 单选自定义「其他」回填：当前答案即自定义文本时，重新打开预填，避免改答丢字（D1）
	if (!q.multiSelect) {
		const v = singleSelected.value[q.id]
		if (v && !q.options.some((o) => o.value === v)) otherText.value[q.id] = v
	}
	otherEditing.value[q.id] = true
	nextTick(() => otherInputEl.value?.focus())
}
/** 是否存在「自定义其他」答案（已选值不在 options 内） */
function hasCustomOther(q: AskUserQuestion): boolean {
	if (q.multiSelect) return customOtherValues(q).length > 0
	const v = singleSelected.value[q.id]
	return !!v && !q.options.some((o) => o.value === v)
}
/** 「其他…」行选中态：单选自定义文本 / 多选含自定义项时点亮 */
function otherIsSelected(q: AskUserQuestion): boolean {
	return hasCustomOther(q)
}
/** multiSelect：列出不在 options 内的自定义「其他」条目（可见可移除渲染，D1 修复静默丢弃后的可见性缺口） */
function customOtherValues(q: AskUserQuestion): string[] {
	if (!q.multiSelect) return []
	const optVals = new Set(q.options.map((o) => o.value))
	return (multiSelected.value[q.id] ?? []).filter((v) => !optVals.has(v))
}
/** 移除一条自定义「其他」条目 */
function removeCustomOther(q: AskUserQuestion, val: string) {
	multiSelected.value[q.id] = (multiSelected.value[q.id] ?? []).filter((v) => v !== val)
}
function cancelOther(q: AskUserQuestion) {
	otherEditing.value[q.id] = false
	otherText.value[q.id] = ''
}
function submitOther(q: AskUserQuestion) {
	const text = otherText.value[q.id]?.trim()
	if (!text) return
	otherEditing.value[q.id] = false
	otherText.value[q.id] = ''
	if (q.multiSelect) {
		// fix：multiSelect 的「其他」进已选集合（旧实现写单选暂存位，提交时被静默丢弃）
		const prev = multiSelected.value[q.id] ?? []
		if (!prev.includes(text)) multiSelected.value[q.id] = [...prev, text]
	} else if (props.questions.length === 1) {
		emit('submit', { answers: { [q.id]: [text] } })
		return
	} else {
		singleSelected.value[q.id] = text
	}
	if (props.questions.length > 1) {
		if (answeredCount.value === props.questions.length) {
			doSubmit()
			return
		}
		advanceToNextUnanswered()
	}
}
</script>

<template>
	<div class="ask-user-card">
		<!-- 多题：分段进度条 + 元信息（T1，sticky 顶部，T0 有界滚动时常驻） -->
		<div v-if="isMulti" class="ask-progress">
			<div class="ask-progress-track" aria-hidden="true">
				<i
					v-for="(q, i) in props.questions"
					:key="q.id"
					:class="{ 'is-past': i < currentIndex, 'is-cur': i === currentIndex }"
				/>
			</div>
			<div class="ask-progress-meta">
				<span>第 {{ currentIndex + 1 }} / {{ props.questions.length }} 题</span>
				<span class="ask-progress-count">已答 {{ answeredCount }} / {{ props.questions.length }}</span>
			</div>
		</div>

		<!-- 当前题（单题卡即唯一题；多题卡即 current） -->
		<div class="ask-question" :key="current.id">
			<div class="ask-question-head">
				<div class="ask-question-text">
					<span v-if="current.intent === 'script_freeze'" data-test="script-freeze-badge" class="ask-freeze-badge">这是剧本冻结</span>
					{{ current.question }}
				</div>
				<button
					type="button"
					class="ask-skip"
					:disabled="skipped.has(current.id)"
					:aria-label="skipped.has(current.id) ? '已跳过此题' : '跳过此题，稍后可返回'"
					@click="skip(current)"
				>{{ skipped.has(current.id) ? '已跳过' : '跳过' }}</button>
			</div>
			<!-- P0-2（2026-11-11）：方案本体直接内联在确认卡里——题面之上是方案摘要 + 步骤清单，
			     让用户「看到方案再决策」，而非对着一句标题做选择。plan 由 propose_plan 经 SSE 透传。 -->
			<div v-if="current.plan" class="ask-plan">
				<div class="ask-plan-head">
					<span class="ask-plan-title">{{ current.plan.summary }}</span>
					<span v-if="current.plan.explanation" class="ask-plan-explanation">{{ current.plan.explanation }}</span>
				</div>
			<ol class="ask-plan-steps">
				<li v-for="(step, i) in current.plan.steps" :key="i" class="ask-plan-step">
					<span class="ask-plan-step-index">{{ i + 1 }}</span>
					<span class="ask-plan-step-text">{{ step.content }}</span>
					<span v-if="step.activeForm" class="ask-plan-step-active">{{ step.activeForm }}</span>
				</li>
			</ol>
			<!-- A-3（2026-11-15）：声明式假设/范围区块 —— 缺省键不出现，旧方案卡形态不变 -->
			<div v-if="current.plan.assumptions?.length" class="ask-plan-meta">
				<span class="ask-plan-meta-label">假设</span>
				<ul class="ask-plan-assumptions">
					<li v-for="(a, i) in current.plan.assumptions" :key="i" class="ask-plan-assumption">{{ a }}</li>
				</ul>
			</div>
			<div v-if="current.plan.scope" class="ask-plan-meta">
				<span class="ask-plan-meta-label">范围</span>
				<div class="ask-plan-scope">
					<p v-if="current.plan.scope.inScope?.length" class="ask-plan-scope-row">
						<span class="ask-plan-scope-tag">覆盖</span>{{ current.plan.scope.inScope.join("；") }}
					</p>
					<p v-if="current.plan.scope.outOfScope?.length" class="ask-plan-scope-row">
						<span class="ask-plan-scope-tag">排除</span>{{ current.plan.scope.outOfScope.join("；") }}
					</p>
				</div>
			</div>
			<!-- D2：机器可读变更承诺预览（缺省键不出现，旧卡形态不变） -->
			<div v-if="planChangeView" class="ask-plan-meta ask-plan-changes" data-test="plan-changes">
				<span class="ask-plan-meta-label">将要发生的变更</span>
				<p class="ask-plan-scope-row">{{ planChangeView.summary }}</p>
				<ul class="ask-plan-assumptions">
					<li v-for="(line, i) in planChangeView.lines" :key="i" class="ask-plan-change-row">
						<span class="ask-plan-scope-tag">{{ line.label }}</span>{{ line.detail }}
					</li>
				</ul>
			</div>
			</div>
			<!-- D2 基数信号：单选用 ○ / 多选用 ☑，稳定标签，不随选项增减变化 -->
			<div class="ask-cardinality" :aria-label="current.multiSelect ? '本题可多选' : '本题单选'">
				<svg v-if="current.multiSelect" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5" y="5" width="14" height="14" rx="3" /><path d="m8 12 3 3 5-6" /></svg>
				<svg v-else viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="12" cy="12" r="7" /></svg>
				<span>{{ current.multiSelect ? '可多选' : '单选' }}</span>
			</div>
			<div class="ask-options">
				<button
					v-for="(opt, i) in current.options"
					:key="opt.value"
					type="button"
					class="ask-chip"
					:class="{ 'is-selected': current.multiSelect ? isSelected(current.id, opt.value) : singleSelected[current.id] === opt.value }"
					:aria-pressed="current.multiSelect ? isSelected(current.id, opt.value) : singleSelected[current.id] === opt.value"
					:disabled="skipped.has(current.id)"
					@click="pick(current, opt.value)"
				>
					<span class="ask-chip-lead" aria-hidden="true">
						<span class="ask-chip-index">{{ i + 1 }}</span>
					</span>
					<span class="ask-chip-label">{{ opt.label }}</span>
					<span class="ask-chip-check" :class="{ 'is-multi': current.multiSelect }" aria-hidden="true">
						<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="m5 13 4 4L19 7" /></svg>
					</span>
				</button>
				<!-- 「其他」收进选项列表末位：点选原地展开输入，回车/完成即提交（与选项同通道） -->
				<template v-if="current.allowOther !== false">
					<div v-if="otherEditing[current.id]" class="ask-other-editor">
						<input
							ref="otherInputEl"
							v-model="otherText[current.id]"
							type="text"
							class="ask-other-input"
							placeholder="直接写下你的想法"
							@keyup.enter="submitOther(current)"
							@keyup.escape="cancelOther(current)"
						/>
						<button type="button" class="ask-other-done" @click="submitOther(current)">完成</button>
					</div>
					<button
						v-else
						type="button"
						class="ask-chip ask-chip-other"
						:class="{ 'is-selected': otherIsSelected(current) }"
						aria-label="其他：输入自定义答案"
						@click="startOther(current)"
					>
						<span class="ask-chip-lead" aria-hidden="true">
							<span class="ask-chip-marker ask-chip-marker-add">
								<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 5v14M5 12h14" /></svg>
							</span>
						</span>
						<span class="ask-chip-label">其他…</span>
					</button>
				</template>
				<!-- D1 修复：multiSelect 自定义「其他」条目可见且可移除（否则提交后用户看不到/无法取消） -->
				<template v-if="current.multiSelect">
					<button
						v-for="cust in customOtherValues(current)"
						:key="'custom-' + cust"
						type="button"
						class="ask-chip ask-chip-custom is-selected"
						:aria-label="'移除自定义项：' + cust"
						@click="removeCustomOther(current, cust)"
					>
						<span class="ask-chip-lead" aria-hidden="true">
							<span class="ask-chip-marker ask-chip-marker-edit">
								<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>
							</span>
						</span>
						<span class="ask-chip-label">{{ cust }}</span>
						<span class="ask-chip-remove" aria-hidden="true">×</span>
					</button>
				</template>
			</div>
			<button
				v-if="current.multiSelect && (multiSelected[current.id]?.length ?? 0) > 0"
				type="button"
				class="ask-multi-confirm"
				@click="confirmMulti()"
			>确认（已选 {{ (multiSelected[current.id] ?? []).length }} 项）</button>
			<div v-if="skipped.has(current.id)" class="ask-skipped-note">
				<span>此题已跳过</span>
				<button type="button" class="ask-unskip" @click="unskip(current)">重新作答</button>
			</div>
		</div>

		<!-- 静默链接区（T2 逃生 + 文字描述通道）：次级呈现，不与主路径争夺注意力 -->
		<div class="ask-footnote">
			<button
				v-if="answeredCount > 0 && answeredCount < props.questions.length"
				type="button"
				class="ask-partial"
				@click="submitPartial()"
			>提交已答部分（{{ answeredCount }}）</button>
			<button type="button" class="ask-cancel" @click="emit('cancel')">都不合适？改用文字描述</button>
		</div>

		<!-- 多题：底部固定导航（T1），sticky 常驻 -->
		<div v-if="isMulti" class="ask-nav">
			<button
				type="button"
				class="ask-nav-prev"
				:disabled="currentIndex === 0"
				@click="goPrev()"
			>上一题</button>
			<button
				v-if="currentIndex < props.questions.length - 1"
				type="button"
				class="ask-nav-next"
				@click="goNext()"
			>下一题<svg v-if="currentAnswered" class="ask-next-check" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 13 4 4L19 7" /></svg></button>
			<button
				v-else
				type="button"
				class="ask-nav-submit"
				@click="doSubmit()"
			>提交</button>
		</div>
	</div>
</template>

<style scoped>
/* ── 卡片：raised 面 + xl 圆角 + 轻阴影；T0 有界自滚，绝不依赖宿主滚动容器 ── */
.ask-user-card {
	display: flex;
	flex-direction: column;
	gap: var(--lnk-space-3);
	padding: var(--lnk-pad-card);
	border: 1px solid var(--lnk-border-subtle);
	border-radius: var(--lnk-radius-xl);
	background: var(--lnk-surface-raised);
	color: var(--lnk-text-primary);
	box-shadow: var(--lnk-shadow-sm);
	font-size: var(--lnk-text-base);
	max-height: min(60vh, 520px);
	min-height: 0;
	overflow-y: auto;
}

/* ── 分段进度条 + 元信息（sticky 顶部；负 margin 盖住卡片内边距，滚动时不漏底） ── */
.ask-progress {
	position: sticky;
	top: 0;
	z-index: 1;
	display: flex;
	flex-direction: column;
	gap: var(--lnk-space-2);
	margin: calc(-1 * var(--lnk-pad-card)) calc(-1 * var(--lnk-pad-card)) 0;
	padding: var(--lnk-pad-card) var(--lnk-pad-card) var(--lnk-space-1);
	background: var(--lnk-surface-raised);
}
.ask-progress-track {
	display: flex;
	gap: var(--lnk-space-1);
}
.ask-progress-track i {
	height: 4px;
	flex: 1;
	border-radius: var(--lnk-radius-full);
	background: var(--lnk-surface-sunken);
	transition: background var(--lnk-duration-base) var(--lnk-ease-standard), opacity var(--lnk-duration-base) var(--lnk-ease-standard);
}
.ask-progress-track i.is-past {
	background: var(--lnk-accent);
}
.ask-progress-track i.is-cur {
	background: var(--lnk-accent);
	opacity: 0.45;
}
.ask-progress-meta {
	display: flex;
	justify-content: space-between;
	align-items: baseline;
	font-size: var(--lnk-text-xs);
	color: var(--lnk-text-muted);
}
.ask-progress-count {
	font-variant-numeric: tabular-nums;
}

/* ── 题干 + 跳过（右上 ghost 位） ── */
.ask-question {
	display: flex;
	flex-direction: column;
	gap: var(--lnk-space-3);
}
.ask-question-head {
	display: flex;
	align-items: flex-start;
	justify-content: space-between;
	gap: var(--lnk-space-3);
}
.ask-question-text {
	font-size: var(--lnk-text-md);
	font-weight: var(--lnk-weight-semibold);
	line-height: var(--lnk-lh-md);
	color: var(--lnk-text-primary);
}
.ask-freeze-badge {
	display: inline-block;
	margin-right: 0.5rem;
	padding: 0.05rem 0.4rem;
	border: 1px solid var(--lnk-border-default);
	border-radius: 0.25rem;
	color: var(--lnk-accent-text);
	font-size: 0.7rem;
}

/* ── P0-2（2026-11-11）：确认卡内联方案本体（摘要 + 有序步骤），让用户先看方案再决策 ── */
.ask-plan {
	display: flex;
	flex-direction: column;
	gap: var(--lnk-space-2);
	padding: var(--lnk-space-3);
	border: 1px solid var(--lnk-border-subtle);
	border-radius: var(--lnk-radius-lg);
	background: var(--lnk-surface-sunken);
}
.ask-plan-head {
	display: flex;
	flex-direction: column;
	gap: var(--lnk-space-1);
}
.ask-plan-title {
	font-size: var(--lnk-text-sm);
	font-weight: var(--lnk-weight-semibold);
	color: var(--lnk-text-primary);
	line-height: var(--lnk-lh-sm);
}
.ask-plan-explanation {
	font-size: var(--lnk-text-xs);
	color: var(--lnk-text-secondary);
	line-height: var(--lnk-lh-xs);
}
.ask-plan-steps {
	display: flex;
	flex-direction: column;
	gap: var(--lnk-space-1);
	margin: 0;
	padding: 0;
	list-style: none;
}
.ask-plan-step {
	display: flex;
	align-items: baseline;
	gap: var(--lnk-space-2);
	font-size: var(--lnk-text-sm);
	color: var(--lnk-text-primary);
	line-height: var(--lnk-lh-sm);
}
.ask-plan-step-index {
	flex: none;
	display: inline-flex;
	align-items: center;
	justify-content: center;
	min-width: var(--lnk-space-4);
	height: var(--lnk-space-4);
	border-radius: var(--lnk-radius-full);
	background: var(--lnk-accent-subtle);
	color: var(--lnk-accent-text);
	font-size: var(--lnk-text-xs);
	font-weight: var(--lnk-weight-semibold);
	font-variant-numeric: tabular-nums;
}
.ask-plan-step-active {
	color: var(--lnk-text-muted);
	font-size: var(--lnk-text-xs);
}
/* ── A-3（2026-11-15）：假设/范围区块（缺省不渲染，旧卡形态不变）── */
.ask-plan-meta {
	display: flex;
	flex-direction: column;
	gap: var(--lnk-space-1);
}
.ask-plan-meta-label {
	font-size: var(--lnk-text-xs);
	font-weight: var(--lnk-weight-semibold);
	color: var(--lnk-text-secondary);
}
.ask-plan-assumptions {
	display: flex;
	flex-direction: column;
	gap: var(--lnk-space-1);
	margin: 0;
	padding: 0;
	list-style: none;
}
.ask-plan-assumption {
	font-size: var(--lnk-text-xs);
	color: var(--lnk-text-secondary);
	line-height: var(--lnk-lh-xs);
	padding-left: var(--lnk-space-2);
	border-left: 2px solid var(--lnk-border-subtle);
}
.ask-plan-scope {
	display: flex;
	flex-direction: column;
	gap: var(--lnk-space-1);
}
.ask-plan-scope-row {
	margin: 0;
	font-size: var(--lnk-text-xs);
	color: var(--lnk-text-secondary);
	line-height: var(--lnk-lh-xs);
}
.ask-plan-scope-tag {
	display: inline-block;
	margin-right: var(--lnk-space-2);
	padding: 0 var(--lnk-space-1);
	border-radius: var(--lnk-radius-sm);
	background: var(--lnk-accent-subtle);
	color: var(--lnk-accent-text);
	font-size: var(--lnk-text-xs);
}
/* D2：变更承诺明细行（只消费既有 L2/L3 令牌） */
.ask-plan-change-row {
	font-size: var(--lnk-text-xs);
	color: var(--lnk-text-secondary);
	line-height: var(--lnk-lh-xs);
}
.ask-skip {
	flex: none;
	padding: var(--lnk-space-1) var(--lnk-space-2);
	border: none;
	border-radius: var(--lnk-radius-sm);
	background: none;
	color: var(--lnk-text-muted);
	font-family: inherit;
	font-size: var(--lnk-text-sm);
	cursor: pointer;
	transition: color var(--lnk-duration-instant) var(--lnk-ease-standard);
}
.ask-skip:hover:not(:disabled) {
	color: var(--lnk-text-primary);
}
.ask-skip:focus-visible {
	outline: 2px solid var(--lnk-border-focus);
	outline-offset: 2px;
}
.ask-skip:disabled {
	color: var(--lnk-text-disabled);
	cursor: not-allowed;
}

/* ── 选项：全宽触控行（≥44px）；默认 sunken 井，选中翻面 + accent 对勾 ── */
.ask-options {
	display: flex;
	flex-direction: column;
	gap: var(--lnk-space-2);
}
.ask-chip {
	display: flex;
	align-items: center;
	justify-content: space-between;
	gap: var(--lnk-gap-inline);
	width: 100%;
	min-height: var(--lnk-touch-target);
	padding: var(--lnk-space-2) var(--lnk-space-3);
	border: 1px solid transparent;
	border-radius: var(--lnk-radius-lg);
	background: var(--lnk-surface-sunken);
	color: var(--lnk-text-primary);
	font-family: inherit;
	font-size: var(--lnk-text-base);
	font-weight: var(--lnk-weight-medium);
	text-align: left;
	cursor: pointer;
	transition: transform var(--lnk-duration-instant) var(--lnk-ease-standard), border-color var(--lnk-duration-fast) var(--lnk-ease-standard), background var(--lnk-duration-fast) var(--lnk-ease-standard);
}
@media (hover: hover) {
	.ask-chip:hover:not(:disabled) {
		border-color: var(--lnk-border-default);
	}
}
.ask-chip:active:not(:disabled) {
	transform: scale(0.98);
}
.ask-chip:focus-visible {
	outline: 2px solid var(--lnk-border-focus);
	outline-offset: 2px;
}
.ask-chip.is-selected {
	border-color: var(--lnk-accent-border);
	background: var(--lnk-surface-raised);
	box-shadow: 0 0 0 2px var(--lnk-accent-subtle);
}
.ask-chip:disabled {
	color: var(--lnk-text-disabled);
	cursor: not-allowed;
}
.ask-chip-label {
	flex: 1 1 auto;
	min-width: 0;
}
.ask-chip-check {
	flex: none;
	display: flex;
	align-items: center;
	justify-content: center;
	width: var(--lnk-space-5);
	height: var(--lnk-space-5);
	border-radius: var(--lnk-radius-full);
	background: var(--lnk-accent);
	color: var(--lnk-text-on-accent);
	opacity: 0;
	transform: scale(0.5);
	transition: opacity var(--lnk-duration-fast) var(--lnk-ease-standard), transform var(--lnk-duration-base) var(--lnk-ease-spring);
}
.ask-chip.is-selected .ask-chip-check {
	opacity: 1;
	transform: scale(1);
}
/* 增强版方案A：末尾选中徽标形状随题型——多选为圆角方形☑，单选保持圆形（与题级 .ask-cardinality 标签同族） */
.ask-chip-check.is-multi {
	border-radius: var(--lnk-radius-lg);
}
.ask-chip-check svg {
	width: var(--lnk-space-3);
	height: var(--lnk-space-3);
}
.ask-chip-other .ask-chip-label {
	color: var(--lnk-text-secondary);
}

/* ── D2 基数信号标签：单选用 ○ / 多选用 ☑，稳定呈现，不随选项增减变化 ── */
.ask-cardinality {
	display: inline-flex;
	align-items: center;
	gap: var(--lnk-space-1);
	font-size: var(--lnk-text-xs);
	color: var(--lnk-text-muted);
	line-height: var(--lnk-lh-xs);
}
.ask-cardinality svg {
	width: var(--lnk-space-3);
	height: var(--lnk-space-3);
	flex: none;
}

/* ── D3 序号（左前缀簇）：增强版方案A 去 ○/□ 类型圈，仅留序号 1..n；类型由题级标签承载 ── */
.ask-chip-lead {
	display: inline-flex;
	align-items: center;
	gap: var(--lnk-space-2);
	flex: none;
}
.ask-chip-marker {
	display: inline-flex;
	align-items: center;
	justify-content: center;
	width: var(--lnk-space-5);
	height: var(--lnk-space-5);
	color: var(--lnk-text-muted);
}
.ask-chip-marker svg {
	width: var(--lnk-space-4);
	height: var(--lnk-space-4);
}
.ask-chip.is-selected .ask-chip-marker {
	color: var(--lnk-accent-text);
}
.ask-chip-marker-add,
.ask-chip-marker-edit {
	color: var(--lnk-text-secondary);
}
.ask-chip-index {
	font-size: var(--lnk-text-sm);
	font-weight: var(--lnk-weight-medium);
	color: var(--lnk-text-muted);
	font-variant-numeric: tabular-nums;
	min-width: var(--lnk-space-4);
	text-align: center;
}
.ask-chip.is-selected .ask-chip-index {
	color: var(--lnk-text-secondary);
}

/* ── D1 修复：多选自定义「其他」条目可见 + 可移除（否则提交后用户看不到也无法取消） ── */
.ask-chip-remove {
	flex: none;
	display: inline-flex;
	align-items: center;
	justify-content: center;
	width: var(--lnk-space-5);
	height: var(--lnk-space-5);
	border-radius: var(--lnk-radius-full);
	color: var(--lnk-text-secondary);
	font-size: var(--lnk-text-md);
	line-height: 1;
	transition: color var(--lnk-duration-instant) var(--lnk-ease-standard), background var(--lnk-duration-fast) var(--lnk-ease-standard);
}
.ask-chip-custom:hover:not(:disabled) .ask-chip-remove {
	color: var(--lnk-text-primary);
	background: var(--lnk-surface-sunken);
}

/* ── 「其他」展开的输入编辑器：sunken 井 + focus 2px border-focus 外环（Input 规范） ── */
.ask-other-editor {
	display: flex;
	align-items: center;
	gap: var(--lnk-space-2);
	padding: var(--lnk-space-1) var(--lnk-space-1) var(--lnk-space-1) var(--lnk-space-3);
	border: 1px solid var(--lnk-border-default);
	border-radius: var(--lnk-radius-lg);
	background: var(--lnk-surface-sunken);
	transition: border-color var(--lnk-duration-fast) var(--lnk-ease-standard), box-shadow var(--lnk-duration-fast) var(--lnk-ease-standard);
}
.ask-other-editor:focus-within {
	border-color: var(--lnk-border-focus);
	box-shadow: 0 0 0 2px var(--lnk-border-focus);
}
.ask-other-input {
	flex: 1;
	min-width: 0;
	min-height: calc(var(--lnk-touch-target) - 2 * var(--lnk-space-1));
	border: none;
	background: none;
	color: var(--lnk-text-primary);
	font-family: inherit;
	font-size: var(--lnk-text-base);
}
.ask-other-input::placeholder {
	color: var(--lnk-text-muted);
}
.ask-other-input:focus {
	outline: none;
}
.ask-other-done {
	flex: none;
	padding: var(--lnk-space-2) var(--lnk-space-3);
	border: none;
	border-radius: var(--lnk-radius-full);
	background: var(--lnk-accent);
	color: var(--lnk-text-on-accent);
	font-family: inherit;
	font-size: var(--lnk-text-sm);
	font-weight: var(--lnk-weight-medium);
	cursor: pointer;
	transition: background var(--lnk-duration-fast) var(--lnk-ease-standard), transform var(--lnk-duration-instant) var(--lnk-ease-standard);
}
.ask-other-done:hover {
	background: var(--lnk-accent-hover);
}
.ask-other-done:active {
	transform: scale(0.98);
}
.ask-other-done:focus-visible {
	outline: 2px solid var(--lnk-border-focus);
	outline-offset: 2px;
}

/* ── multiSelect 确认：primary pill（每屏唯一主操作） ── */
.ask-multi-confirm {
	align-self: flex-start;
	min-height: var(--lnk-control-sm);
	padding: 0 var(--lnk-space-4);
	border: none;
	border-radius: var(--lnk-radius-full);
	background: var(--lnk-accent);
	color: var(--lnk-text-on-accent);
	font-family: inherit;
	font-size: var(--lnk-text-sm);
	font-weight: var(--lnk-weight-medium);
	cursor: pointer;
	transition: background var(--lnk-duration-fast) var(--lnk-ease-standard), transform var(--lnk-duration-instant) var(--lnk-ease-standard);
}
.ask-multi-confirm:hover {
	background: var(--lnk-accent-hover);
}
.ask-multi-confirm:active {
	transform: scale(0.98);
}
.ask-multi-confirm:focus-visible {
	outline: 2px solid var(--lnk-border-focus);
	outline-offset: 2px;
}

/* ── 跳过提示（可返回） ── */
.ask-skipped-note {
	display: flex;
	align-items: center;
	gap: var(--lnk-space-2);
	font-size: var(--lnk-text-sm);
	color: var(--lnk-text-muted);
}
.ask-unskip {
	padding: 0;
	border: none;
	background: none;
	color: var(--lnk-accent-text);
	font-family: inherit;
	font-size: var(--lnk-text-sm);
	cursor: pointer;
}
.ask-unskip:hover {
	text-decoration: underline;
	text-underline-offset: 2px;
}
.ask-unskip:focus-visible {
	outline: 2px solid var(--lnk-border-focus);
	outline-offset: 2px;
}

/* ── 静默链接区：逃生口存在但不争夺注意力 ── */
.ask-footnote {
	display: flex;
	flex-wrap: wrap;
	justify-content: center;
	gap: var(--lnk-space-1) var(--lnk-space-4);
	padding-top: var(--lnk-space-1);
}
.ask-partial,
.ask-cancel {
	padding: var(--lnk-space-1) var(--lnk-space-2);
	border: none;
	border-radius: var(--lnk-radius-sm);
	background: none;
	font-family: inherit;
	font-size: var(--lnk-text-sm);
	cursor: pointer;
	transition: color var(--lnk-duration-instant) var(--lnk-ease-standard);
}
.ask-partial {
	color: var(--lnk-accent-text);
	font-weight: var(--lnk-weight-medium);
}
.ask-cancel {
	color: var(--lnk-text-muted);
}
.ask-partial:hover,
.ask-cancel:hover {
	text-decoration: underline;
	text-underline-offset: 2px;
}
.ask-partial:focus-visible,
.ask-cancel:focus-visible {
	outline: 2px solid var(--lnk-border-focus);
	outline-offset: 2px;
}

/* ── 底部导航（sticky 底部；负 margin 盖住卡片内边距） ── */
.ask-nav {
	position: sticky;
	bottom: 0;
	z-index: 1;
	display: flex;
	align-items: center;
	justify-content: space-between;
	gap: var(--lnk-space-3);
	margin: 0 calc(-1 * var(--lnk-pad-card)) calc(-1 * var(--lnk-pad-card));
	padding: var(--lnk-space-3) var(--lnk-pad-card) var(--lnk-pad-card);
	border-top: 1px solid var(--lnk-border-subtle);
	background: var(--lnk-surface-raised);
}
.ask-nav-prev {
	min-height: var(--lnk-control-sm);
	padding: 0 var(--lnk-space-2);
	border: none;
	border-radius: var(--lnk-radius-sm);
	background: none;
	color: var(--lnk-text-secondary);
	font-family: inherit;
	font-size: var(--lnk-text-base);
	cursor: pointer;
	transition: color var(--lnk-duration-instant) var(--lnk-ease-standard);
}
.ask-nav-prev:hover:not(:disabled) {
	color: var(--lnk-text-primary);
}
.ask-nav-prev:disabled {
	color: var(--lnk-text-disabled);
	cursor: not-allowed;
}
.ask-nav-prev:focus-visible {
	outline: 2px solid var(--lnk-border-focus);
	outline-offset: 2px;
}
.ask-nav-next,
.ask-nav-submit {
	display: inline-flex;
	align-items: center;
	gap: var(--lnk-space-1);
	min-height: var(--lnk-control-md);
	padding: 0 var(--lnk-space-5);
	border: none;
	border-radius: var(--lnk-radius-full);
	background: var(--lnk-accent);
	color: var(--lnk-text-on-accent);
	font-family: inherit;
	font-size: var(--lnk-text-base);
	font-weight: var(--lnk-weight-medium);
	cursor: pointer;
	transition: background var(--lnk-duration-fast) var(--lnk-ease-standard), transform var(--lnk-duration-instant) var(--lnk-ease-standard);
}
.ask-nav-next:hover,
.ask-nav-submit:hover {
	background: var(--lnk-accent-hover);
}
.ask-nav-next:active,
.ask-nav-submit:active {
	transform: scale(0.98);
}
.ask-nav-next:focus-visible,
.ask-nav-submit:focus-visible {
	outline: 2px solid var(--lnk-border-focus);
	outline-offset: 2px;
}
.ask-next-check {
	width: var(--lnk-space-3);
	height: var(--lnk-space-3);
}

/* ── 动效降级（Design_system §2.9） ── */
@media (prefers-reduced-motion: reduce) {
	.ask-user-card *,
	.ask-user-card *::before,
	.ask-user-card *::after {
		animation-duration: 0.01ms !important;
		animation-iteration-count: 1 !important;
		transition-duration: 0.01ms !important;
	}
}
</style>
