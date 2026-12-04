/** @vitest-environment node */

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const panelSrc = readFileSync(resolve(import.meta.dirname, 'VideoDockPanel.vue'), 'utf8')
const bottom = panelSrc.split('bottom-toolbar-actions')[1] ?? ''

describe('VideoDockPanel bottom dock', () => {
  it('does not render model capability badges', () => {
    expect(panelSrc).not.toContain('VideoCapabilityBadges')
    expect(panelSrc).not.toContain('V·A 参考')
    expect(panelSrc).not.toContain('连续镜')
  })

  it('keeps the bottom bar to model, params and generate', () => {
    expect(bottom).toContain('UniversalModelSelector')
    expect(bottom).toContain('VideoSettingsSelector')
    expect(bottom).toContain('DockGenerateButton')
    expect(bottom).not.toContain('文生视频')
    expect(bottom).not.toContain('图生视频')
    expect(bottom).not.toContain('参考生成')
    expect(bottom).not.toContain('延续上一镜')
    expect(bottom).not.toContain('接下一段')
    expect(bottom).not.toContain('dock-advanced')
  })

  it('places capability-only actions next to the chip strip', () => {
    expect(panelSrc).toContain('dock-video-chip-actions')
    expect(panelSrc).toContain('inferVideoDockMode')
    expect(panelSrc).not.toContain('title="文生视频"')
    expect(panelSrc).not.toContain('title="图生视频"')
    expect(panelSrc).not.toContain('dock-advanced')
  })

  it('snaps video settings on model switch with a one-shot hint (shared snapVideoSettingsToCapabilities)', () => {
    expect(panelSrc).toContain('snapVideoSettingsToCapabilities')
    expect(panelSrc).toContain('watch(videoModel')
    expect(panelSrc).toContain('ElMessage.info(adjusted')
  })

  it('does not embed the ref-preflight banner or client-side probe (server owns preflight)', () => {
    expect(panelSrc).not.toContain('dock-ref-preflight-alert')
    expect(panelSrc).not.toContain('ElAlert')
    expect(panelSrc).not.toContain('refreshRefPreflight')
    expect(panelSrc).not.toContain('loadCachedRefPreflight')
    expect(panelSrc).not.toContain('probeMedia')
    expect(panelSrc).not.toContain('evaluateMediaRefPreflight')
    expect(panelSrc).not.toContain('studioApi')
    // 失败 toast 兜底保留：错误回显仍按 refKey 定位（服务端拦截文案含「参考图 N」）
    expect(panelSrc).toContain('pendingPreflightToast')
    expect(panelSrc).toContain('ElMessage.error')
  })
})

describe('Seedance 2.5 任务类型接线（第4刀前端）', () => {
  it('任务类型 chips 仅在 supportedTaskTypes 非空时渲染', () => {
    expect(panelSrc).toContain('v-if="supportedTaskTypes.length"')
    expect(panelSrc).toContain('supportedTaskTypes = computed(() => capabilities.value.supportedTaskTypes')
  })

  it('edit 前置引导：强制 adaptive + duration=-1，无视频参考禁用', () => {
    expect(panelSrc).toContain("aspectRatio: 'adaptive'")
    expect(panelSrc).toContain('duration: -1')
    expect(panelSrc).toContain('editPreconditionBlocked')
    expect(panelSrc).toContain("'编辑任务需要至少 1 条参考视频'")
  })

  it('draft 开关仅在 supportsDraftPreview 时渲染', () => {
    expect(panelSrc).toContain('v-if="capabilities.supportsDraftPreview"')
    expect(panelSrc).toContain('toggleDraft')
  })

  it('切到不支持任务类型的模型时清空（防脏数据透传）', () => {
    expect(panelSrc).toContain('supportedTaskTypes ?? []).length === 0')
    expect(panelSrc).toContain("syncField('videoTaskType', undefined)")
  })

  it('state 从 node data 读写（videoTaskType/draft）', () => {
    expect(panelSrc).toContain('data.videoTaskType as string | undefined')
    expect(panelSrc).toContain('data.draft === true')
  })
})
