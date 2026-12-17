// 2026-12-17：参数微调卡片桌面形态接线判据——
// PC 端贴屏幕左缘 + 限宽到对话侧栏宽度（panelDocked），移动端保持满宽底部 sheet。
// 形态分叉走 useAgentMobileLayout；此处用可控 mock 分别取证两个分支。
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mount } from '@vue/test-utils'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ctrl = vi.hoisted(() => ({ mobile: false }))

vi.mock('@/composables/useAgentMobileLayout', async () => {
  const { computed } = await import('vue')
  return {
    useAgentMobileLayout: () => ({ isMobileLayout: computed(() => ctrl.mobile) }),
  }
})

import ProposeTuneSheet from './ProposeTuneSheet.vue'
import MobileSheet from '@/components/mobile/MobileSheet.vue'
import type { ProposalCanvasNode } from '@/composables/useProposalNodeData'

const sfc = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), 'ProposeTuneSheet.vue'),
  'utf8',
)

const seedNode: ProposalCanvasNode = {
  id: 'n1',
  type: 'image',
  data: {
    label: '产品主图',
    prompt: '极简电竞耳机主图',
    imageModel: 'navo-pro',
    imageAspect: '1:1',
    imageResolution: '2K',
    imageCount: 1,
    style: '写实',
  },
}

function mountSheet() {
  return mount(ProposeTuneSheet, {
    props: { open: true, nodeId: 'n1', canvasNodes: [seedNode] },
    global: { stubs: { teleport: true } },
  })
}

describe('ProposeTuneSheet 桌面形态接线（2026-12-17）', () => {
  beforeEach(() => {
    ctrl.mobile = false
  })

  it('PC：MobileSheet 收到 panelDocked=true（贴左限宽到对话栏）', () => {
    const w = mountSheet()
    expect(w.findComponent(MobileSheet).props('panelDocked')).toBe(true)
  })

  it('移动端：panelDocked=false，保持满宽底部 sheet', () => {
    ctrl.mobile = true
    const w = mountSheet()
    expect(w.findComponent(MobileSheet).props('panelDocked')).toBe(false)
  })

  it('源码接线：只经 useAgentMobileLayout 分流，无硬编码断点补丁', () => {
    expect(sfc).toContain("import { useAgentMobileLayout } from '@/composables/useAgentMobileLayout'")
    expect(sfc).toContain(':panel-docked="!isMobileLayout"')
    expect(sfc).not.toMatch(/@media/)
  })
})
