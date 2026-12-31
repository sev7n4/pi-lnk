/**
 * 抖音适配器（M0 实测结论：**首期不支持下载**）。
 *
 * M0 实测（2026-12-31，api 容器内 yt-dlp 2026.12.12）：
 * - `douyin.com/video/<id>` 与 `v.douyin.com/<code>` 均返回
 *   `HTTP Error 403` → `Fresh cookies (not necessarily logged in) are needed`。
 * ⇒ 按规格 §3.1 / §13 U-3：首期返回 `needs_login`，**不做账号凭据/cookie 托管**，
 *   不吸收第三方签名补丁；如需支持，由产品后续决定是否接入 cookie 托管方案。
 */
import { WebContentError } from '../web-content.types'
import type { AdapterRunContext, AdapterOutcome, WebContentAdapter } from './types'

export class DouyinAdapter implements WebContentAdapter {
  async run(_ctx: AdapterRunContext): Promise<AdapterOutcome> {
    throw new WebContentError(
      'needs_login',
      '抖音页面/分享链接需要新鲜 Cookies 才能取到视频详情（实测 HTTP 403 Fresh cookies are needed）',
      '本版不做抖音登录态托管；请改用可公开访问的直链，或换支持的平台（B 站）。',
    )
  }
}
