import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import { resetAudioPlaybackForTest } from '@/utils/audioPlayback'
import AgentCharacterCardB2 from './AgentCharacterCardB2.vue'
import type { CharacterCardPartData } from './turnTimeline'

const BASE: CharacterCardPartData = {
  cardId: 'cc-1',
  versionId: 'v-1',
  versionNo: 3,
  name: '简宁',
  turnaroundUrl: 'https://cdn.example.com/jianing-turnaround.png',
  voiceProfileId: 'vp-jianing',
  voiceRefUrl: 'https://cdn.example.com/jianing-ref.wav',
  voiceSource: 'cloned',
}

function mountCard(over: Partial<CharacterCardPartData> = {}) {
  return mount(AgentCharacterCardB2, { props: { card: { ...BASE, ...over } } })
}

afterEach(() => {
  resetAudioPlaybackForTest()
})

describe('AgentCharacterCardB2 — B′ 分栏精简版', () => {
  it('三视图 2:1 原比例 contain 零裁切，画面区零浮层胶囊（C6 零遮挡）', () => {
    const w = mountCard()
    const media = w.find('[data-testid="sse-cc-media"]')
    const img = w.find('[data-testid="sse-cc-turnaround"]')
    expect(img.attributes('src')).toBe(BASE.turnaroundUrl)
    // scoped CSS 不进 w.html()：读源码断言 2:1 原比例 + contain（非 cover）
    const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'AgentCharacterCardB2.vue'), 'utf8')
    expect(src).toMatch(/\.sse-cc-b2__media img\s*\{[^}]*object-fit:\s*contain/)
    expect(src).toMatch(/\.sse-cc-b2__media\s*\{[^}]*width:\s*288px[^}]*height:\s*144px/)
    expect(media.find('[data-testid="sse-cc-voice-capsule"]').exists()).toBe(false)
    expect(media.find('[data-testid="sse-cc-lock-icon"]').exists()).toBe(false)
    expect(media.find('[data-testid="sse-cc-version"]').exists()).toBe(false)
  })

  it('右栏仅保留角色卡徽标 / vN / 角色名 / 音色胶囊，且波形 18 根不溢出', () => {
    const w = mountCard()
    expect(w.find('[data-testid="sse-cc-name"]').text()).toBe('简宁')
    expect(w.find('[data-testid="sse-cc-version"]').text()).toBe('v3')
    expect(w.find('.sse-cc-b2__kind').text()).toContain('角色卡')
    expect(w.findAll('[data-testid="sse-cc-wave"] i')).toHaveLength(18)
  })

  it('音色胶囊波形条自适应收缩、时长单行不换行（44px 波形区不溢出）', () => {
    const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'AgentCharacterCardB2.vue'), 'utf8')
    expect(src).toMatch(/\.sse-cc-b2__wave\s*\{[^}]*width:\s*44px[^}]*overflow:\s*hidden/)
    expect(src).toMatch(/\.sse-cc-b2__wave i\s*\{[^}]*flex:\s*1 1 0[^}]*min-width:\s*1px/)
    expect(src).toMatch(/\.sse-cc-b2__duration\s*\{[^}]*white-space:\s*nowrap/)
  })

  it('底条 🔒 / 🕐 纯图标 + tooltip，锁定数角标命中才出现', () => {
    const w = mountCard({ lockedCount: 3, historyVersionCount: 3 })
    const lock = w.find('[data-testid="sse-cc-lock-icon"]')
    const hist = w.find('[data-testid="sse-cc-history-icon"]')
    expect(lock.attributes('title')).toContain('已锁定 3 个镜头')
    expect(lock.find('.sse-cc-b2__cnt').text()).toBe('3')
    expect(hist.attributes('title')).toContain('共 3 版')
    expect(lock.text()).not.toMatch(/锁定面/)
    expect(hist.text()).not.toMatch(/版本历史/)
  })

  it('锁定到节点 CTA 发出 cardId，且不自行建绑定', () => {
    const w = mountCard()
    w.find('[data-testid="sse-cc-lock-to-node"]').trigger('click')
    expect(w.emitted('lockToNode')).toEqual([['cc-1']])
  })

  it('无音色试听音频时禁用播放按钮，时长保持 00:00（不造假）', () => {
    const w = mountCard({ voiceRefUrl: null })
    const play = w.find('[data-testid="sse-cc-voice-play"]')
    expect(play.attributes('disabled')).toBeDefined()
    expect(w.find('.sse-cc-b2__duration').text()).toBe('00:00')
    expect(w.find('audio').exists()).toBe(false)
  })

  it('新版本缺省字段时不崩、不显示 vN 徽标', () => {
    const w = mountCard({ versionNo: null, turnaroundUrl: '', voiceRefUrl: undefined })
    expect(w.find('[data-testid="sse-cc-version"]').exists()).toBe(false)
    expect(w.find('[data-testid="sse-cc-turnaround"]').exists()).toBe(false)
    expect(w.find('[data-testid="sse-cc-name"]').text()).toBe('简宁')
  })
})

describe('AgentCharacterCardB2 — SSE 状态变体', () => {
  it('⭐ generating：显示「生成中…」骨架，无假图、无音色胶囊、CTA 禁用', () => {
    const w = mountCard({ status: 'generating', cardId: '', versionNo: null, turnaroundUrl: '', voiceRefUrl: null })
    expect(w.attributes('data-status')).toBe('generating')
    expect(w.find('[data-testid="sse-cc-state-placeholder"]').text()).toContain('生成中')
    expect(w.find('[data-testid="sse-cc-turnaround"]').exists()).toBe(false)
    expect(w.find('[data-testid="sse-cc-voice-capsule"]').exists()).toBe(false)
    expect(w.find('[data-testid="sse-cc-lock-to-node"]').attributes('disabled')).toBeDefined()
  })

  it('⭐ failed：显示错误文案，无假图、无音色胶囊、CTA 禁用', () => {
    const w = mountCard({ status: 'failed', turnaroundUrl: '', voiceRefUrl: null, errorText: '音色未登记' })
    expect(w.attributes('data-status')).toBe('failed')
    expect(w.find('[data-testid="sse-cc-error"]').text()).toBe('音色未登记')
    expect(w.find('[data-testid="sse-cc-turnaround"]').exists()).toBe(false)
    expect(w.find('[data-testid="sse-cc-voice-capsule"]').exists()).toBe(false)
    expect(w.find('[data-testid="sse-cc-lock-to-node"]').attributes('disabled')).toBeDefined()
  })

  it('⭐ archived：保留历史图与信息、显示「已归档」，CTA 禁用', () => {
    const w = mountCard({ status: 'archived' })
    expect(w.attributes('data-status')).toBe('archived')
    expect(w.find('[data-testid="sse-cc-archived-tag"]').text()).toBe('已归档')
    expect(w.find('[data-testid="sse-cc-turnaround"]').exists()).toBe(true)
    expect(w.find('[data-testid="sse-cc-lock-to-node"]').attributes('disabled')).toBeDefined()
  })

  it('缺省 status = ready：CTA 可用（零回归）', () => {
    const w = mountCard()
    expect(w.attributes('data-status')).toBe('ready')
    expect(w.find('[data-testid="sse-cc-lock-to-node"]').attributes('disabled')).toBeUndefined()
  })
})

describe('AgentCharacterCardB2 — 编辑态显现入口', () => {
  it('⭐ 常态零编辑按钮（保住 B′ 唯一主 CTA）；hover 显现「编辑三视图 / 更换音色」两个独立入口', async () => {
    const w = mountCard()
    expect(w.find('[data-testid="sse-cc-edit-turnaround"]').exists()).toBe(false)
    expect(w.find('[data-testid="sse-cc-edit-voice"]').exists()).toBe(false)
    await w.trigger('mouseenter')
    expect(w.find('[data-testid="sse-cc-edit-turnaround"]').exists()).toBe(true)
    expect(w.find('[data-testid="sse-cc-edit-voice"]').exists()).toBe(true)
    await w.find('[data-testid="sse-cc-edit-turnaround"]').trigger('click')
    await w.find('[data-testid="sse-cc-edit-voice"]').trigger('click')
    expect(w.emitted('editTurnaround')).toEqual([['cc-1']])
    expect(w.emitted('editVoice')).toEqual([['cc-1']])
  })

  it('⭐ generating / failed 态即使 hover 也不显现编辑入口（无假编辑）', async () => {
    const gen = mountCard({ status: 'generating', cardId: '', turnaroundUrl: '' })
    await gen.trigger('mouseenter')
    expect(gen.find('[data-testid="sse-cc-edit-turnaround"]').exists()).toBe(false)
    const fail = mountCard({ status: 'failed', turnaroundUrl: '' })
    await fail.trigger('mouseenter')
    expect(fail.find('[data-testid="sse-cc-edit-voice"]').exists()).toBe(false)
  })
})
