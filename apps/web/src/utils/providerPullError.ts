export type PullModelsErrorKind =
  | 'agnes_domain_mismatch'
  | 'egress_unavailable'
  | 'invalid_key'
  | 'generic'

export interface PullModelsErrorHint {
  kind: PullModelsErrorKind
  hint: string
}

/**
 * BYOK 拉取模型失败的用户可读引导。
 *
 * 背景（2026-12-26 生产实证）：
 * - Agnes 的 401「无效的令牌」常是 **Key 与站点域名不匹配**（Key 有效，打错站点），
 *   直接把上游 JSON 抛给用户会让人反复怀疑/更换正确的 Key；
 * - 代理隧道楔死/超时是**服务器出口故障**，与用户 Key 无关，旧文案「手动填写的模型已保存，
 *   可稍后…」掩盖了真实原因。
 *
 * 只做分类与提示，不修改原始错误文本（原文仍展示，便于排障）。
 */
export function classifyPullModelsError(raw: string): PullModelsErrorHint {
  const s = (raw || '').replace(/\s+/g, ' ')

  if (
    /HTTP 401/.test(s)
    && /agnes/i.test(s)
    && /无效的令牌|invalid token|unauthorized/i.test(s)
  ) {
    return {
      kind: 'agnes_domain_mismatch',
      hint: '这是 Key 与 Agnes 站点域名不匹配，不是 Key 错误：请把 Base URL 改为 https://apihub.agnes-ai.cn/v1（兼容国内/国际 Key），保存后重新拉取，无需更换 Key。',
    }
  }

  if (
    /出站代理|代理隧道|直连重试|无法连接渠道网关|Proxy CONNECT/i.test(s)
    || /timeout|超时/i.test(s)
  ) {
    return {
      kind: 'egress_unavailable',
      hint: '服务器出站链路异常（代理不可用，直连重试仍未成功），与你的 API Key 无关。请稍后重试或联系运维恢复代理隧道。',
    }
  }

  if (/HTTP 401|无效的令牌|invalid api key|incorrect api key|unauthorized/i.test(s)) {
    return {
      kind: 'invalid_key',
      hint: '上游拒绝了 API Key（401）。请确认密钥复制完整、未过期/未删除，且 Base URL 与 Key 所属站点一致。',
    }
  }

  return { kind: 'generic', hint: '' }
}
