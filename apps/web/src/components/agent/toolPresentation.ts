/**
 * P1 工具展示注册表（设计 §2 第 2 层）：执行过程步骤 → 图标 + 人话短语。
 * 纯映射表 + 纯函数，不进事件契约（D2）；未知工具兜底 ⚙ 调用 {name}。
 */

export interface ToolPresentation {
  icon: string
  verb: string
}

/** 注册表：精确名命中 > run_ 前缀 > 兜底（P1#3 全量覆盖 28 个本地工具）。 */
export const TOOL_PRESENTATION: Record<string, ToolPresentation> = {
  // read（感知/检查）
  get_canvas_summary: { icon: '🔍', verb: '感知画布' },
  get_node: { icon: '🔍', verb: '查看节点' },
  get_generation_status: { icon: '⏱', verb: '查看生成状态' },
  get_generation_diagnostic: { icon: '🩺', verb: '诊断生成问题' },
  get_canvas_layout: { icon: '🗺', verb: '查看画布布局' },
  check_continuity: { icon: '🩹', verb: '连续性自检' },
  list_generation_tasks: { icon: '📋', verb: '查看生成任务' },
  list_user_assets: { icon: '📁', verb: '查看素材库' },
  // write（创作/编辑）
  upsert_prompt_node: { icon: '📝', verb: '写入节点' },
  upsert_media_node: { icon: '✏️', verb: '创建节点' },
  set_node_text: { icon: '✏️', verb: '编辑文案' },
  attach_refs: { icon: '📎', verb: '挂参考素材' },
  propose_generation: { icon: '🖼️', verb: '提议生成' },
  apply_sidebar_attachments: { icon: '📥', verb: '应用引用素材' },
  apply_asset_to_node: { icon: '🖼️', verb: '应用素材' },
  save_node_to_asset_library: { icon: '💾', verb: '存入素材库' },
  duplicate_node: { icon: '⧉', verb: '复制节点' },
  upload_media_to_canvas: { icon: '📤', verb: '上传素材' },
  grid_slice_image: { icon: '🔲', verb: '九宫格切图' },
  connect_nodes: { icon: '🔗', verb: '连接节点' },
  // SP-A（2026-10-21）：批量建节点（一次调用一批，自动排布整齐）
  create_nodes_batch: { icon: '📐', verb: '批量创建节点' },
  remove_edges: { icon: '🔌', verb: '删除连线' },
  introduce_nodes_to_agent: { icon: '🧲', verb: '引入画布节点' },
  cancel_generation: { icon: '⏹', verb: '取消生成' },
  delete_nodes: { icon: '🗑', verb: '删除节点' },
  update_node: { icon: '✏️', verb: '更新节点' },
  // 感知 / 记忆 / 文档（B-N 批次）
  web_search: { icon: '🌐', verb: '联网搜索' },
  web_fetch: { icon: '🧾', verb: '抓取网页' },
  // 2027-01-01：网页内容抓取 / 热度发现（规格 2027-01-01-web-content-fetch-trending §9）
  fetch_web_content: { icon: '📥', verb: '抓取网页内容' },
  web_trending: { icon: '🔥', verb: '查看热门内容' },
  read_document: { icon: '📄', verb: '读取文档' },
  save_memory: { icon: '🧷', verb: '记入记忆' },
  recall_memory: { icon: '🔎', verb: '回忆记忆' },
  list_model_options: { icon: '🎛', verb: '查看可用模型' },
  // ui_command / skill
  load_skill: { icon: '⚡', verb: '加载技能' },
  ask_user: { icon: '❓', verb: '向你确认' },
  // 系统级（非工具）：上下文压缩（审计 #6，pi_compaction 事件驱动）
  compaction: { icon: '🗜️', verb: '压缩上下文' },
  arrange_nodes: { icon: '🪟', verb: '整理布局' },
  // 分组工具组（2026-10-21）：三者都是 ui_command，走 canvas_command 前端执行。
  // 不登记会落 ⚙ 兜底「调用 group_nodes」，用户读不到人话。
  group_nodes: { icon: '🗃', verb: '打组' },
  ungroup_group: { icon: '🗃', verb: '解组' },
  set_group_color: { icon: '🎨', verb: '改分组色' },
  focus_node: { icon: '🎯', verb: '定位节点' },
  focus_nodes: { icon: '🎯', verb: '定位多个节点' },
  undo: { icon: '↩', verb: '撤销' },
  redo: { icon: '↪', verb: '重做' },
  open_image_editor: { icon: '🎨', verb: '打开图片编辑' },
  // 生产实证补登记（2026-10-14，36h tool_call 扫描：这 5 个全落「处理中」兜底，
  // set_node_generation_params 71 次最高频——正是「创建节点 → 提议生成」之间的那行）
  set_node_generation_params: { icon: '🎛', verb: '设置生成参数' },
  set_video_prompt_preset: { icon: '🎛', verb: '设置视频模板' },
  // 根治 P0/D2（2026-12-01）：权威 label 清单 discovery 工具，与 set 同批常驻
  list_video_prompt_presets: { icon: '📋', verb: '查看视频模板清单' },
  list_generation_scenes: { icon: '🗂', verb: '查看生成场景' },
  render_canvas_view: { icon: '🖼️', verb: '渲染画布视图' },
  todo_write: { icon: '☑️', verb: '记录任务' },
  tool_search: { icon: '🧭', verb: '检索工具' },
  // 2026-10-15 补登记（P1#3 全量覆盖扫描：这 4 个运行时工具此前漏登记，全落 ⚙「已完成」兜底，
  // 与「已完成」语义 bug 同源；现各自人话化，漏登的也会在兜底处自曝真实工具名）
  delete_memory: { icon: '🧹', verb: '删除记忆' },
  propose_plan: { icon: '📐', verb: '拟定计划' },
  spawn_subagent: { icon: '🤖', verb: '派生子代理' },
  // 刀A（2026-11-14 D2 non-block）：background 派生的结果回收入口，与 spawn 对望。
  // 漏登会落 ⚙「调用 collect_subagent_result」自曝兜底（verify-tool-tiering A5）。
  collect_subagent_result: { icon: '📥', verb: '收取子代理结果' },
  view_canvas_media: { icon: '🎞️', verb: '查看画布素材' },
  // VISP S-7（2026-11-05）：read_media 取用户上传附件原图，与 view_canvas_media（画布节点）对望
  read_media: { icon: '📎', verb: '查看上传附件' },
  // VISP Phase 2 Path C（2026-11-06）：确定性布局校验（R-V11：新工具必须登记，漏登=时间线零显示）
  validate_canvas_layout: { icon: '📏', verb: '校验布局' },
  // VoiceStudio P2（2026-11-24 spec §5）：本地声纹引擎 MCP 桥四工具（延迟集，tool_search 激活）
  clone_voice: { icon: '🎙️', verb: '克隆音色' },
  design_voice: { icon: '🎨', verb: '设计音色' },
  transcribe: { icon: '🎧', verb: '音频转写' },
  list_voices: { icon: '🗣️', verb: '查询音色库' },
  // Seed-Audio 1.5 资产变换（2026-12-31 P1）：分轨 / 翻配（延迟集，tool_search 激活）
  separate_audio_tracks: { icon: '🎚️', verb: '音频分轨' },
  dub_video: { icon: '🌐', verb: '视频翻配' },
  // 视频时间线（2026-11-25）：三工具常驻 + A5 展示登记
  video_timeline_create: { icon: '🎬', verb: '编排时间线' },
  video_timeline_edit: { icon: '✂️', verb: '剪辑时间线' },
  video_timeline_render: { icon: '📤', verb: '渲染成片' },
  // 2026-12-31 帧截取（零付费本地抽帧，write_light 常驻 + A5 展示登记）
  video_frame_capture: { icon: '', verb: '截取视频帧' },
  // 角色卡 P0（2026-12-29）：六个延迟 CRUD 工具（1 张三视图图 + 1 个音色）
  character_card_list: { icon: '🗂️', verb: '查看角色卡库' },
  character_card_get: { icon: '🔍', verb: '查看角色卡详情' },
  character_card_create: { icon: '🪪', verb: '创建角色卡' },
  character_card_update: { icon: '🪪', verb: '更新角色卡' },
  character_card_delete: { icon: '🗑', verb: '归档角色卡' },
  character_card_bind: { icon: '🔒', verb: '绑定角色卡' },
}

const RUN_PREFIX_ICON = '🎨'
const FALLBACK_ICON = '⚙'
/** 思考步图标：thinking 不是工具调用，独立图标避免落进 ⚙「调用 xxx」兜底语义。 */
const THINKING_ICON = '🧠'

/** 内部探针工具（决策 5）：绝不向用户暴露原始名，走中性兜底，不进自曝分支。
 *  与 runtimeToolNames / verify-tool-tiering 的探针豁免同源，新增探针请三处同步。 */
const INTERNAL_PROBES = new Set(['t_probe'])

/** P1 时间线默认折叠（v1 不做用户偏好持久化）。 */
export const collapsedDefault = true

/** 从 label 解析 args（reducer 只把 args 写进 label「调用 {name} · {args}」，meta.args 未持久化）。 */
function argsFromLabel(toolName: string, label: string): string | undefined {
  const prefix = `调用 ${toolName} · `
  return label.startsWith(prefix) ? label.slice(prefix.length) : undefined
}

/** 步骤 → { icon, label }：icon/动词查注册表，args 取 meta.args 优先、label 后缀兜底。
 *  status 可选：未登记工具的兜底文案按状态语义化（done 步叫「处理中」是语义 bug，
 *  2026-10-14 生产截图实证「✓ 处理中」）；不传 status 维持「处理中」（旧调用方兼容）。 */
export function presentToolStep(step: {
  label: string
  kind?: string
  status?: string
  meta?: { toolName?: string; args?: string }
}): { icon: string; label: string } {
  // thinking 步（模型思考流）不走工具注册表：直接保留原 label，图标用 🧠
  if (step.kind === 'thinking') return { icon: THINKING_ICON, label: step.label || '思考中…' }
  const name = step.meta?.toolName ?? ''
  if (!name) return { icon: FALLBACK_ICON, label: step.label || '执行步骤' }
  const hit = TOOL_PRESENTATION[name]
  if (!hit) {
    // 内部探针（t_probe 等）：决策 5 绝不吐内部名，按状态走中性兜底，不进自曝分支。
    if (INTERNAL_PROBES.has(name)) {
      const fallbackVerb =
        step.status === 'failed' ? '执行失败' : step.status === 'done' ? '已完成' : '处理中'
      return { icon: FALLBACK_ICON, label: fallbackVerb }
    }
    // run_ 前缀（生成类）→ 🎨；其余未登记工具降级——
    // 把 `upsert_media_node` 这类内部名吐给用户等于没说（决策 5），细节留在线索里。
    if (name.startsWith('run_')) return { icon: RUN_PREFIX_ICON, label: `生成 · ${name.slice(4)}` }
    // mcp__ 连接器工具（mcp-connector Task 6）：形如 mcp__<connectorId>__<toolName>。
    // 只切 mcp__ 之后的第一个 __（indexOf 从下标 5 起），不写贪婪正则——
    // 否则 connector id / 裸名里的下划线段会被吞错位。
    // fix round 1：失败/执行中带状态后缀，与未登记兜底同语义（否则连接器工具失败时与成功同文案）。
    if (name.startsWith('mcp__')) {
      const bare = name.slice(name.indexOf('__', 5) + 2)
      const suffix =
        step.status === 'failed' ? '（失败）' : step.status === 'running' ? '（执行中）' : ''
      return { icon: '🔌', label: `${bare.replace(/_/g, ' ')}${suffix}` }
    }
    // 未登记工具：自曝真实工具名（不掩盖为「已完成」），漏登记在生产一眼可见、可修。
    // 注意：仅对用户态漏登工具自曝；内部探针已在上面拦截（决策 5）。
    const suffix =
      step.status === 'failed' ? '（失败）' : step.status === 'running' ? '（执行中）' : ''
    return { icon: FALLBACK_ICON, label: `调用 ${name}${suffix}` }
  }
  const args = step.meta?.args ?? argsFromLabel(name, step.label)
  return { icon: hit.icon, label: args ? `${hit.verb} · ${args}` : hit.verb }
}

/** 折叠头行：「N 步 · 最新：<icon> <label>」（phase 不计——它是门控提示，不是操作步）。 */
export function timelineHeadline(trace: {
  steps: Array<{ kind: string; label: string; meta?: { toolName?: string; args?: string } }>
}): string {
  const visible = trace.steps.filter((s) => s.kind !== 'phase')
  const last = visible[visible.length - 1]
  if (!last || visible.length === 0) return '0 步'
  const shown = presentToolStep(last)
  return `${visible.length} 步 · 最新：${shown.icon} ${shown.label}`
}
