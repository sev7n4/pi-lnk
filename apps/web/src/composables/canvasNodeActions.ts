import type { InjectionKey, Ref } from 'vue'
import type { GroupDragDelta, GroupHandleDir } from './useCanvasGrouping'

export type CanvasNodeRenameFn = (nodeId: string, title: string) => void
/**
 * 页面级节点 patch 通路（唯一合法的组件侧写节点方式）。
 * 返回语义（2026-11-02 提议微调真写回）：void = 即发即忘（既有消费方不变）；
 * Promise<boolean> = 提供方承诺落库结果，true=已持久化、false=失败——
 * 确认生成前的参数写回必须走承诺形态（先落库后确认，杜绝读旧参数）。
 */
export type CanvasNodePatchFn = (
  nodeId: string,
  patch: Record<string, unknown>,
) => void | Promise<boolean>

export const CANVAS_NODE_RENAME_KEY: InjectionKey<CanvasNodeRenameFn> = Symbol('canvasNodeRename')
export const CANVAS_NODE_PATCH_KEY: InjectionKey<CanvasNodePatchFn> = Symbol('canvasNodePatch')

/** 只读页/回放页注入：true ⇒ 节点组件禁开一切编辑/预览浮层（规格 §9 #12）。 */
export const CANVAS_NODE_READONLY_KEY: InjectionKey<true> = Symbol('CANVAS_NODE_READONLY_KEY')

export type CanvasNodeCancelFn = (nodeId: string) => void
/**
 * S2-3 一键换模型重试：`overrides.modelKey` 可选（向后兼容——既有调用点零改动）。
 * ⛔ overrides 由提供方走页面级 patch（CANVAS_NODE_PATCH_KEY 同一落库通路），
 * 组件侧不得自行直写内部 store。
 */
export type CanvasNodeRetryOverrides = { modelKey?: string }
export type CanvasNodeRetryFn = (
  nodeId: string,
  overrides?: CanvasNodeRetryOverrides,
) => void | Promise<void>
export const CANVAS_NODE_CANCEL_KEY: InjectionKey<CanvasNodeCancelFn> = Symbol('canvasNodeCancel')
export const CANVAS_NODE_RETRY_KEY: InjectionKey<CanvasNodeRetryFn> = Symbol('canvasNodeRetry')

/**
 * 2026-11-10 历史失败分窗：用户点「忽略/不再提示」时由页面级 provider 写
 * `failureScope: 'dismissed'` 并持久化。只改节点 data 的一个字段，
 * 不删节点/记录、不改 status 与退费事实。
 */
export type CanvasNodeDismissFailureFn = (nodeId: string) => void
export const CANVAS_NODE_DISMISS_FAILURE_KEY: InjectionKey<CanvasNodeDismissFailureFn> = Symbol(
  'canvasNodeDismissFailure',
)

export const CANVAS_NODE_LOCATE_FLASH_KEY: InjectionKey<Ref<Set<string>>> = Symbol('canvasNodeLocateFlash')

/** PR1：诊断抽屉「让 Agent 诊断」——预填 composer（不自动发送，等用户显式点发送表达意图）。 */
export type CanvasNodeAgentDiagnoseFn = (info: {
  nodeId: string
  title: string
  userMessage: string
  errorCode?: string
  /** 服务端已脱敏的 errorRaw（getGenerationDiagnostic.providerSnippet）；缺失时预填文本退化为旧行为。 */
  providerSnippet?: string | null
}) => void
export const CANVAS_AGENT_DIAGNOSE_KEY: InjectionKey<CanvasNodeAgentDiagnoseFn> = Symbol('canvasAgentDiagnose')

export type CanvasNodeAddAgentFn = (nodeId: string) => void
export const CANVAS_NODE_ADD_AGENT_KEY: InjectionKey<CanvasNodeAddAgentFn> = Symbol('canvasNodeAddAgent')

/** 长按节点 → 打开上下文菜单（2026-10-19 D-6）：移动端长按手势与 PC 右键共用一个入口。 */
export type CanvasNodeOpenContextMenuFn = (nodeId: string) => void
export const CANVAS_NODE_OPEN_CONTEXT_MENU_KEY: InjectionKey<CanvasNodeOpenContextMenuFn> = Symbol(
  'canvasNodeOpenContextMenu',
)

/** 移动端长按节点 → 请求打开本端动作 sheet（2026-10-22 R1-T5）：与 PC 右键上下文菜单解耦。 */
export type MobileNodeActionRequestFn = (node: { id: string; type: string; data?: any }) => void
export const MOBILE_NODE_ACTION_REQUEST_KEY: InjectionKey<MobileNodeActionRequestFn> = Symbol(
  'mobileNodeActionRequest',
)

/**
 * D4 / H1（§4.9 选择模式）：移动端**选择模式下轻点节点** = 切换该节点的选中态
 * （对标 iOS 照片多选：进入模式后纯靠轻点选节点，不再走「长按 → 弹菜单 → 点多选」）。
 *
 * ⭐ 语义：**切换**（已选 ⇒ 取消选中；未选 ⇒ 加入选中）—— 复用页面层既有的
 *   `toggleNodeInMultiSelect`，不新造选区语义。
 */
export type MobileNodeToggleSelectFn = (nodeId: string) => void
export const MOBILE_NODE_TOGGLE_SELECT_KEY: InjectionKey<MobileNodeToggleSelectFn> = Symbol(
  'mobileNodeToggleSelect',
)

/**
 * 移动端 tap 节点 → 请求打开全屏查看器（图灯箱/视频播放/音频波形/文本阅读器）：
 * 与长按动作 sheet 解耦。
 *
 * ⚠️ **D2 修订（2026-10-27 真机走查④）**：`type` 重新包含 `audio`——
 *   音频波形查看器落地（全屏波形 + 播放控制 + 圈选标注）。原「audio 永不进
 *   查看器」与 §4.3 音频标注承诺矛盾；死分支已删，此为正经分支。
 *   ⇒ 运行时守卫 `isViewableNodeType`（见下）保留——`NodeRenderer` 传来的
 *   `props.type: string` 必须**先守卫再传**（未知类型不开空白全屏）。
 */
export type MobileNodeViewableType = 'image' | 'video' | 'audio' | 'text'

/** 运行时守卫：四类媒体类型可进查看器（其余类型被拦，不开空白全屏）。 */
export function isViewableNodeType(type: string): type is MobileNodeViewableType {
  return type === 'image' || type === 'video' || type === 'audio' || type === 'text'
}

export type MobileNodeOpenViewerFn = (node: {
  id?: string
  type: MobileNodeViewableType
  data?: any
  /** 打开文本阅读器时直接进入就地编辑态（SSE 文本产物「编辑」入口；PC/移动共用） */
  initialEdit?: boolean
}) => void
export const MOBILE_NODE_OPEN_VIEWER_KEY: InjectionKey<MobileNodeOpenViewerFn> = Symbol(
  'mobileNodeOpenViewer',
)

/**
 * SSE 产物长条卡「圆形＋号」⇒ 把产物复制为当前画布上的新节点（文本 / 音频 / 图片 / 视频）。
 * 与画布新建保持同一落库通道（由 CanvasPage 调 addNode + persistUserEdit + focus）。
 * ⭐ 键名保留 `CANVAS_CREATE_TEXT_NODE_FROM_DELIVERY_KEY` 防止消费方契约 churn。
 */
export type CanvasCreateNodeFromDeliveryPayload =
  | { nodeType?: 'text'; content: string; format?: string; title?: string; sourceNodeId?: string }
  | {
      nodeType: 'audio' | 'image' | 'video'
      media: Record<string, unknown>
      title?: string
      sourceNodeId?: string
    }
export type CanvasCreateTextNodeFromDeliveryFn = (
  payload: CanvasCreateNodeFromDeliveryPayload,
) => void
export const CANVAS_CREATE_TEXT_NODE_FROM_DELIVERY_KEY: InjectionKey<CanvasCreateTextNodeFromDeliveryFn> =
  Symbol('canvasCreateTextNodeFromDelivery')

/**
 * 移动端磁贴提示词 chips → 打开**轻量编辑器**（规格 v1.5 §4.12.7，拍板项 P）。
 *
 * ⭐ 历史包袱说明（key 名保留防 Tile / NodeRenderer 契约 churn）：
 *   本键曾指向**提示词全文审核层**（`MobileNodePromptReviewSheet`，§4.7.1 / §4.8.1，
 *   2026-10-27 S1 批次）。v1.5（2026-10-29）评审退役该层——chips 直达编辑器，
 *   提示词全文改由编辑器内阅读。provide 体在 CanvasPage（空 prompt 守卫保留）。
 */
export type MobileNodeOpenPromptReviewFn = (node: {
  id?: string
  type: MobileNodeViewableType
  data?: any
}) => void
export const MOBILE_NODE_OPEN_PROMPT_REVIEW_KEY: InjectionKey<MobileNodeOpenPromptReviewFn> =
  Symbol('mobileNodeOpenPromptReview')

/**
 * 移动端 tap **空节点** → 请求打开编辑 sheet（R2-T2，2026-10-23 真机走查）。
 *
 * ⭐ 为什么需要它：真机走查发现「点空白节点会进入空白全屏」——
 *   `NodeRenderer.onTileOpen` 无条件开 viewer，而 viewer 的 img/video 均 `v-if="url"`
 *   ⇒ 空节点 tap 得到一片空白。
 *   修法：tap 意图由纯函数 `resolveMobileNodeTapIntent` 单一判定（viewer / editor / none），
 *   空节点 → none（无 op + 轻提示；编辑只走长按，D1/D3 2026-10-25）。
 */
export type MobileNodeOpenEditorFn = (node: {
  id?: string
  type: 'image' | 'video' | 'audio' | 'text'
  data?: any
}) => void
export const MOBILE_NODE_OPEN_EDITOR_KEY: InjectionKey<MobileNodeOpenEditorFn> = Symbol(
  'mobileNodeOpenEditor',
)

/**
 * 移动端时间线卡片 ⤢ → 打开 1:1 编辑浮层（A+B+C 2026-12-24 拍板）。
 * 画布 fitView 把工作台压到 ≈0.356×，卡片脱离画布 transform 后仍是同一个
 * VideoTimelineCard（compact 尺寸令牌），窗口由 MobileCanvasShell 唯一拥有。
 */
export type MobileNodeOpenTimelineEditorFn = (node: { id?: string; data?: any }) => void
export const MOBILE_NODE_OPEN_TIMELINE_EDITOR_KEY: InjectionKey<MobileNodeOpenTimelineEditorFn> =
  Symbol('mobileNodeOpenTimelineEditor')

/**
 * 长按后抑制紧随的合成 click（2026-10-19 D-6）：touchend preventDefault 在个别
 * WebKit 版本不总抑制 click，节点组件与页面级 @node-click 经此对象双保险。
 * markSuppressed 记一个 350ms 短窗；窗口外的 click 一律放行。
 */
export interface CanvasNodeClickGuard {
  markSuppressed: () => void
  shouldSuppress: () => boolean
}
export const CANVAS_NODE_CLICK_GUARD_KEY: InjectionKey<CanvasNodeClickGuard> = Symbol(
  'canvasNodeClickGuard',
)

/** 移动端多选模式激活态（D-4）：节点组件据此渲染勾选徽标。 */
export const CANVAS_MULTI_SELECT_ACTIVE_KEY: InjectionKey<Ref<boolean>> = Symbol(
  'canvasMultiSelectActive',
)

/**
 * 重命名请求（D-6）：页面级（长按 sheet「重命名」）置 nodeId，节点组件监听并
 * 打开行内重命名输入（与 PC dblclick 同一个输入框）；节点消费后自行清 null。
 * 不直接调 renameNode —— 那是「提交」，这里要的是「打开输入态」。
 */
export const CANVAS_NODE_RENAME_REQUEST_KEY: InjectionKey<Ref<string | null>> = Symbol(
  'canvasNodeRenameRequest',
)

export const CANVAS_REF_PICK_ACTIVE_KEY: InjectionKey<Ref<boolean>> = Symbol('canvasRefPickActive')
export const CANVAS_REF_PICK_NODE_IDS_KEY: InjectionKey<Ref<Set<string>>> = Symbol('canvasRefPickNodeIds')
export const CANVAS_REF_PICK_REJECT_KEY: InjectionKey<Ref<string | null>> = Symbol('canvasRefPickReject')

/**
 * 分组框 8 方向缩放（2026-10-21，与裁剪/扩图同源交互）。
 *
 * 组件侧只做两件事：把指针位移按 zoom 换算成画布坐标、调本回调把
 * (groupId, dir, delta) 交回页面。**delta 为 null = 本次拖拽已结束**，
 * 页面据此落库（拖拽过程中逐帧写库会把 undo 栈和 IO 冲垮）。
 *
 * ⛔ 组件不得直写 nodes —— nodes 是受控模式的唯一真值，只有页面能改。
 *
 * 之所以包一层 `Ref`：视口在运行时会变（窗口 resize / 移动端↔PC），
 * 「移动端不给缩放手柄」必须跟着变；provide 一个值就锁死在 setup 那一刻了。
 * 同 `CANVAS_NODE_LOCATE_FLASH_KEY` 的 Ref 注入形状。
 */
export type CanvasGroupResizeFn = (
  groupId: string,
  dir: GroupHandleDir,
  delta: GroupDragDelta | null,
) => void
export const CANVAS_GROUP_RESIZE_KEY: InjectionKey<Ref<CanvasGroupResizeFn | null>> =
  Symbol('canvasGroupResize')

/**
 * A2-3：节点上的「交付交回件」⇒ 打开修复项卡片。
 *
 * ⭐ 为什么走页面级回调而不是组件内直接渲染卡片：
 * 节点容器尺寸固定（width/height）且可能裁剪溢出 ⇒ 卡片内联展开会被裁掉或撑破布局
 * ⇒ 卡片由**页面级浮层**承载，节点只负责「徽标 + 请求打开」。
 */
export type CanvasDeliveryRepairOpenFn = (nodeId: string) => void
export const CANVAS_DELIVERY_REPAIR_OPEN_KEY: InjectionKey<CanvasDeliveryRepairOpenFn> = Symbol(
  'canvasDeliveryRepairOpen',
)

/**
 * ⭐ 角色卡绑定事实（2026-12-30，spec 2026-12-30-character-card-canvas-lock-edge-design §3.2）。
 *
 * 注入方 = CanvasPage（拉 `GET /character-cards/session-bindings`）。
 * 消费方 = NeoBaseNode（节点标题栏锁标记，**零遮挡**形态）。
 *
 * ⚠️ 为什么走 provide/inject 而不是 prop：节点外壳是全部 10+ 种节点类型共用的
 * （与「未完成角标」「交付交回徽标」同款做法）⇒ 一处覆盖全部类型，
 * 且新增节点类型不必再改一遍外壳。
 */
export const CANVAS_CHARACTER_CARD_BINDINGS_KEY: InjectionKey<
  Ref<import('@/utils/characterCardBindings').CharacterCardBindingFact[]>
> = Symbol('canvasCharacterCardBindings')

/**
 * SSE 角色卡产物卡 B′ 的「锁定到节点」CTA 注入点（2026-12-31）。
 *
 * 注入方 = CanvasPage（按 cardId 回读角色卡最新已登记版本，投影成画布角色卡复合节点）；
 * 消费方 = AgentSideRail ← AgentTurnTimeline ← AgentCharacterCardB2。
 * ⚠️ 这里只做「投影到画布」，不建绑定 —— 绑定仍由用户拖线（或 agent character_card_bind）完成，
 * 保持乙方案「绑定是 SSOT、连线是视图」的单一语义。
 */
export const CANVAS_ADD_CHARACTER_CARD_BY_ID_KEY: InjectionKey<(cardId: string) => void> =
  Symbol('canvasAddCharacterCardById')
