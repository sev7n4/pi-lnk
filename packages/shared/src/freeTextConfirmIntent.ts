/**
 * 自由文本确认意图解析（FR-1）。
 *
 * 规格：2026-12-09-one-confirm-video-chain-design.md FR-1 / AC3。
 *
 * ⭐ 为什么必须是**纯函数 + 服务端事实**（回代码核实后的真实缺口）：
 * 既有 `lateAnswerInject`（pi-runtime `session-manager.ts:2520`）把用户回应转成
 * 纯文本 `"[迟到答案] 用户此前对提问（…）的回应…"` 塞回模型 ⇒
 * 模型**无法机械区分**「这是对上一张确认卡的确认」与「这是一条新的创作请求」。
 * 生产后果：用户回一句「确认，下一条再拍个片子」⇒ 后半句被当成新请求追加，
 * 前半句的确认意图丢失 ⇒ 「一句话成片」永远走不完。
 *
 * ⇒ 本模块提供**确定性判定**：由服务端根据「门是否存在」+「文本意图」结算，
 * **不交给模型自由猜测**（规格 FR-1 判据：确认解析由状态与结构化 pending 卡驱动）。
 *
 * ⭐ fail-closed：拿不准 ⇒ `unknown`（不结算）。宁可让用户再点一次按钮，
 * 也不要把「不是确认」误判成「确认」而误触发付费生成。
 */

export type FreeTextIntent =
  /** 明确确认：可结算为对当前 pending 门的确认。 */
  | 'confirm'
  /** 明确拒绝/取消：结算为 decline。 */
  | 'decline'
  /** 含修改意图：进入修订流程，**不进入执行**（FR-1 第 4 条）。 */
  | 'revise'
  /** 与确认无关的普通消息：正常当作新一轮请求。 */
  | 'new_request'
  /** 拿不准：fail-closed，不结算。 */
  | 'unknown'

export interface FreeTextIntentResult {
  intent: FreeTextIntent
  /** 命中的词（便于日志与可观测，不用于决策以外的事）。 */
  matched?: string
}

/**
 * 明确确认词（白名单）。
 *
 * ⚠️ 只收**短且无歧义**的短语；长句一律不收（长句更可能是在描述新的需求）。
 */
const CONFIRM_WORDS = [
  '确认',
  '确定',
  '同意',
  '可以',
  '没问题',
  '就这样',
  '按这个做',
  '按这个来',
  '照这个做',
  '开始生成',
  '开始吧',
  '生成吧',
  '开拍',
  '动手',
  'go',
  'ok',
  'okay',
  'yes',
  'y',
]

/**
 * 明确否定词（**优先级最高**）。
 *
 * ⚠️ 必须先于确认词判定：「先别做，确认一下」里含「确认」但语义是拒绝。
 */
const DECLINE_WORDS = [
  '取消',
  '算了',
  '不用了',
  '不要',
  '先别',
  '别做',
  '不做了',
  '停',
  '停下',
  '暂缓',
  '以后再说',
  '先不',
  'no',
  'cancel',
]

/**
 * 修改意图词——进入修订流程，不得进入执行（FR-1 第 4 条）。
 *
 * ⚠️ 词表要覆盖**组合式**说法（用户不会精确说「换图」，会说「换张图」「换一下参考图」），
 * 否则真实施行时命中率会远低于预期（这正是 A2 测试第一次跑就暴露的缺口）。
 */
const REVISE_WORDS = [
  // 换素材类
  '换图',
  '换张图',
  '换张',
  '换个',
  '换一个',
  '换素材',
  '换参考',
  '换张参考',
  '换成',
  '重新生成素材',
  // 改参数类
  '改时长',
  '时长改',
  '改一下时长',
  '改时长',
  '改下时长',
  '改参数',
  '改模型',
  '改分辨率',
  '改画幅',
  '改音频',
  '改音效',
  // 通用修改类
  '改一下',
  '改改',
  '改个',
  '修改',
  '调整',
  '重做',
  '重新做',
  '不太对',
  '不对',
  '换掉',
]

/** 归一化：去空白、全角转半角、小写。 */
function normalize(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/[\uff01-\uff5e]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
    .replace(/\s+/g, '')
}

/** 命中检测：整词包含即可（中文无词边界）。 */
function hit(normalized: string, words: string[]): string | undefined {
  for (const w of words) {
    if (normalized.includes(normalize(w))) return w
  }
  return undefined
}

/**
 * 判定一条自由文本对当前 pending 门的意图。
 *
 * @param text 用户原始文本
 * @param hasPendingGate 当前线程是否存在**活的** pending 确认门
 */
export function classifyFreeTextIntent(text: string, hasPendingGate: boolean): FreeTextIntentResult {
  const raw = text ?? ''
  const n = normalize(raw)
  if (!n) return { intent: 'unknown' }

  // 无门 ⇒ 没有可结算的对象 ⇒ 普通消息（不是确认、也不是取消）。
  // ⚠️ 顺序要点：**「有没有门」必须先于所有词表判定**。
  //   否则「取消」在没有 pending 门时会被判成 decline ⇒ 语义上无门可取消，
  //   还可能让上层误走取消分支（比 new_request 更危险）。
  if (!hasPendingGate) return { intent: 'new_request' }

  // 否定优先（fail-closed 的核心：含「确认」的否定句绝不能当确认）。
  const declined = hit(n, DECLINE_WORDS)
  if (declined) return { intent: 'decline', matched: declined }

  const revised = hit(n, REVISE_WORDS)
  if (revised) return { intent: 'revise', matched: revised }

  const confirmed = hit(n, CONFIRM_WORDS)
  if (confirmed) return { intent: 'confirm', matched: confirmed }

  return { intent: 'unknown' }
}
