/**
 * 网页内容抓取路由纯函数（规格 docs/superpowers/specs/2027-01-01-web-content-fetch-trending-design.md §6.1 / §8.1）。
 *
 * 零 IO、零随机：只做「分享文本 → URL」「URL → 规范化」「host → 适配器路由」三件纯判断，
 * 供服务端适配器分派与前端/工具单测共用。短链展开与出网校验在服务端（需 IO / SSRF 守卫）。
 */

/** 适配器路由名（与规格 §8.1 一致）。 */
export type WebContentRoute =
  | 'bilibili'
  | 'douyin'
  | 'fanqie'
  | 'hongguo'
  | 'generic-html'
  | 'direct'
  | 'unsupported'

/** 平台归一名字符串（纳入返回的 `platform` 字段；`direct` 表示不是已知平台的直链）。 */
export type WebContentPlatform = 'bilibili' | 'douyin' | 'fanqie' | 'hongguo' | 'direct' | 'web'

/** 常见跟踪参数：规范化时剥掉，避免同一内容不同分享链被当成不同 URL。 */
const TRACKING_PARAMS: ReadonlySet<string> = new Set([
  'spm_id_from',
  'vd_source',
  'share_source',
  'share_medium',
  'share_plat',
  'share_session_id',
  'share_tag',
  'share_times',
  'share_from',
  'bbid',
  'ts',
  'from_spmid',
  'from_source',
  'is_story_h5',
  'mid',
  'up_id',
  'timestamp',
  'unique_k',
  'xhsshare',
  'appuid',
  'apptime',
  'fbclid',
  'gclid',
  'igshid',
  'msclkid',
  'ref',
  'ref_src',
])

const TRACKING_PREFIXES = ['utm_', 'share_', 'spm_']

const SHORT_LINK_HOSTS: ReadonlySet<string> = new Set([
  'v.douyin.com',
  'b23.tv',
  'bili2233.cn',
  'novelquickapp.com',
])

/** 已知不支持站点（显式挡下，不用「未识别」冒充支持）。 */
const EGRESS_BLOCKED_HOSTS: ReadonlySet<string> = new Set(['youtube.com', 'youtu.be', 'tiktok.com'])
const UNSUPPORTED_SITE_HOSTS: ReadonlySet<string> = new Set([
  'qidian.com',
  'qimao.com',
  'weibo.com',
  'weibo.cn',
])

const DIRECT_MEDIA_EXTENSIONS: ReadonlySet<string> = new Set([
  '.jpg',
  '.jpeg',
  '.png',
  '.webp',
  '.gif',
  '.bmp',
  '.avif',
  '.mp4',
  '.webm',
  '.mov',
  '.m4v',
  '.mkv',
  '.mp3',
  '.wav',
  '.m4a',
  '.aac',
  '.ogg',
  '.flac',
  '.opus',
])

function hostMatches(host: string, suffix: string): boolean {
  return host === suffix || host.endsWith(`.${suffix}`)
}

function safeHostname(url: string): string | null {
  try {
    return new URL(url).hostname.toLowerCase()
  } catch {
    return null
  }
}

/**
 * 从整段分享文本里抽第一个 http(s) URL。
 * 容忍中文标点 / 换行 / 引号包裹；剥掉尾随标点；非 http(s) 或抽不出 ⇒ null。
 */
export function extractShareUrl(text: string): string | null {
  if (typeof text !== 'string' || !text.trim()) return null
  const matches = text.match(/https?:\/\/[^\s<>"'`\u3000-\u303f\uff00-\uffef]+/gi) ?? []
  for (const raw of matches) {
    const cleaned = raw.replace(/[),.;!?\]}>]+$/g, '')
    const normalized = normalizeUrl(cleaned)
    if (normalized) return normalized
  }
  return null
}

/**
 * 规范化 URL：仅 http(s)；host 小写；去 hash；剥离跟踪参数。
 * 非法 URL 返回 null（调用方映射 `invalid_url`）。
 */
export function normalizeUrl(raw: string): string | null {
  if (typeof raw !== 'string' || !raw.trim()) return null
  let parsed: URL
  try {
    parsed = new URL(raw.trim())
  } catch {
    return null
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
  parsed.hash = ''
  parsed.hostname = parsed.hostname.toLowerCase()
  const keys = [...parsed.searchParams.keys()]
  for (const key of keys) {
    const lower = key.toLowerCase()
    if (TRACKING_PARAMS.has(lower) || TRACKING_PREFIXES.some((p) => lower.startsWith(p))) {
      parsed.searchParams.delete(key)
    }
  }
  return parsed.toString()
}

/** 是否短链域名（需服务端跟随重定向展开，最多 5 跳）。 */
export function isShortLinkHost(host: string): boolean {
  const h = host.toLowerCase()
  return SHORT_LINK_HOSTS.has(h)
}

/** 已知不支持站点的错误码：YouTube / TikTok 是出口不可达（egress_blocked），其余 unsupported_site。 */
export function unsupportedErrorCodeForHost(host: string): 'egress_blocked' | 'unsupported_site' {
  const h = host.toLowerCase()
  if (EGRESS_BLOCKED_HOSTS.has(h) || [...EGRESS_BLOCKED_HOSTS].some((s) => hostMatches(h, s))) {
    return 'egress_blocked'
  }
  return 'unsupported_site'
}

/**
 * 按 URL 的 host（与路径媒体后缀）分派适配器。零 IO：
 * - 平台域 → 对应平台适配器（是否可用由适配器按实测能力决定，未通过实测的一律显式报错）；
 * - 已知不支持域 → `unsupported`；
 * - 路径带常见媒体扩展名 → `direct`；
 * - 其余 → `generic-html`（运行期由响应 content-type 再判 direct / html）。
 */
export function routeByHost(url: string): WebContentRoute {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return 'unsupported'
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return 'unsupported'
  const host = parsed.hostname.toLowerCase()
  if (hostMatches(host, 'fanqienovel.com')) return 'fanqie'
  if (hostMatches(host, 'douyin.com') || host === 'iesdouyin.com') return 'douyin'
  if (hostMatches(host, 'bilibili.com') || host === 'b23.tv' || host === 'bili2233.cn') return 'bilibili'
  if (
    hostMatches(host, 'novelquickapp.com') ||
    hostMatches(host, 'hongguoduanju.com') ||
    hostMatches(host, 'hongguo.com')
  ) {
    return 'hongguo'
  }
  if (
    [...EGRESS_BLOCKED_HOSTS].some((s) => hostMatches(host, s)) ||
    [...UNSUPPORTED_SITE_HOSTS].some((s) => hostMatches(host, s))
  ) {
    return 'unsupported'
  }
  const lastSegment = parsed.pathname.split('/').pop() ?? ''
  const dot = lastSegment.lastIndexOf('.')
  if (dot >= 0) {
    const ext = lastSegment.slice(dot).toLowerCase()
    if (DIRECT_MEDIA_EXTENSIONS.has(ext)) return 'direct'
  }
  return 'generic-html'
}

/** 归一平台名（返回给模型的 `platform` 字段）。 */
export function platformOfRoute(route: WebContentRoute): WebContentPlatform {
  switch (route) {
    case 'bilibili':
    case 'douyin':
    case 'fanqie':
    case 'hongguo':
      return route
    default:
      return 'direct'
  }
}

/** 取出规范化 URL 的 host（测试与日志用；非法返回空串）。 */
export function hostOf(url: string): string {
  return safeHostname(url) ?? ''
}
