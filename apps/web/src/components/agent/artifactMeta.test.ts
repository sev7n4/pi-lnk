import { describe, expect, it } from 'vitest'
import {
  ARTIFACT_TITLE_MAX_LEN,
  UNKNOWN_ARTIFACT_NODE_TYPE,
  defaultArtifactTitle,
  isPlaceholderArtifactTitle,
  resolveArtifactNodeTitle,
} from './artifactMeta'

/**
 * 产物卡默认命名 / 默认标题 / 默认类型规则回归锁（2026-12-31）。
 * 产品口径：同一节点在画布与对话产物卡同名；缺省标题回落类型名（不显示「未命名」）；
 * 未知类型统一「产物」，⛔ 不冒充 `'image'`。
 */
describe('artifactMeta — 默认命名规则', () => {
  it('defaultArtifactTitle：四类已知类型取画布 NEO_NODE_META 标签；未知统一「产物」', () => {
    expect(defaultArtifactTitle('image')).toBe('图片')
    expect(defaultArtifactTitle('video')).toBe('视频')
    expect(defaultArtifactTitle('audio')).toBe('音频')
    expect(defaultArtifactTitle('text')).toBe('文本')
    expect(defaultArtifactTitle('')).toBe('产物')
    expect(defaultArtifactTitle(UNKNOWN_ARTIFACT_NODE_TYPE)).toBe('产物')
    expect(defaultArtifactTitle('mystery')).toBe('产物')
  })

  it('resolveArtifactNodeTitle：显式名 title → label → prompt 摘要 → 类型名', () => {
    expect(
      resolveArtifactNodeTitle('video', { title: '屎壳郎滚球 10s', label: '旧名', prompt: 'p' }),
    ).toBe('屎壳郎滚球 10s')
    expect(resolveArtifactNodeTitle('video', { label: '旧名', prompt: 'p' })).toBe('旧名')
    expect(resolveArtifactNodeTitle('audio', { title: '   ', prompt: '一段旁白提示词' })).toBe(
      '一段旁白提示词',
    )
    expect(resolveArtifactNodeTitle('audio', {})).toBe('音频')
    expect(resolveArtifactNodeTitle('mystery', {})).toBe('产物')
    expect(resolveArtifactNodeTitle('image', null)).toBe('图片')
  })

  it('标题超 20 字截断（与 add_node 暂存/产物卡口径一致）', () => {
    const long = '这是一段超过二十个字符的标题需要被截断处理掉尾部多余内容'
    const out = resolveArtifactNodeTitle('text', { title: long })
    expect(out.length).toBe(ARTIFACT_TITLE_MAX_LEN)
    expect(long.startsWith(out)).toBe(true)
  })

  it('isPlaceholderArtifactTitle：空 / 旧「未命名」/ 类型默认名视为占位，真实名不是', () => {
    expect(isPlaceholderArtifactTitle(undefined, 'audio')).toBe(true)
    expect(isPlaceholderArtifactTitle('', 'audio')).toBe(true)
    expect(isPlaceholderArtifactTitle('未命名', 'video')).toBe(true)
    expect(isPlaceholderArtifactTitle('音频', 'audio')).toBe(true)
    expect(isPlaceholderArtifactTitle('产物', 'unknown')).toBe(true)
    expect(isPlaceholderArtifactTitle('屎壳郎滚球 10s', 'video')).toBe(false)
    expect(isPlaceholderArtifactTitle('音频', 'image')).toBe(false)
  })
})
