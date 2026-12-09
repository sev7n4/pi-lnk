/**
 * 视频时间线渲染能力开关——**单一来源**（single source of truth）。
 *
 * 为什么必须收口：三处需要同一口径，改一处不改另一处就会出现新的漂移。
 * - `apps/server` `VideoTimelineService.renderEnabled()`：渲染作业**是否受理**
 * - `apps/server` `AgentService.getCapabilities()`：下发给前端的**能力位**
 * - `apps/web`   `CanvasNodeVideo.vue`：导出按钮的**启用判定**
 *
 * 背景（2026-12-09 生产取证）：此前前端导出按钮读的是**构建期**变量
 * `import.meta.env.VITE_VIDEO_TIMELINE_RENDER_ENABLED === 'true'`，
 * 而生产 web bundle 并未注入该变量 ⇒ 后端 `VIDEO_TIMELINE_RENDER_ENABLED=true`、
 * 渲染 worker 正常、助手侧 `video_timeline_render` 也能出片，
 * 但普通用户看到的导出按钮**恒为禁用态**（"后端开、前端关"的假失败）。
 *
 * ⇒ 本模块把判据收敛到「**服务端进程环境变量**」一个口径：
 * 后端能力变化后**无需重建 web**，前端刷新即可生效。
 *
 * ⚠️ 与既有 `generationTimeoutBudget.ts` 同构：数字/判据收敛到一处，
 * 关系用锁测试钉死。改本文件必须跑
 * `packages/shared/src/videoTimelineRenderCapability.test.ts`、
 * `apps/server/src/agent/agent.service.capabilities.test.ts`、
 * `apps/web/src/composables/useCapabilities.test.ts`。
 */

/** 环境变量名（服务端进程级）。前端**不得**读它，只能读能力端点下发的布尔位。 */
export const VIDEO_TIMELINE_RENDER_ENV = 'VIDEO_TIMELINE_RENDER_ENABLED'

/**
 * 渲染能力是否启用（服务端口径）。
 *
 * ⚠️ 只认**字面量** `'true'`：其它值（含 `'1'`、`'TRUE'`）一律视为未启用。
 * 这与 `VideoTimelineService.renderEnabled()` 的既有语义一致 —— 收口时
 * **不得**顺手放宽成宽松布尔解析，否则「后端关、前端开」的假失败会反向出现。
 */
export function isVideoTimelineRenderEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env[VIDEO_TIMELINE_RENDER_ENV] === 'true'
}
