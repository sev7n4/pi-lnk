import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import type { Ref } from 'vue'
import { sharedDiagnosticCache } from '@/utils/generationDiagnostic'
import type { GenerationRecord } from '@/services/studio-api'

/**
 * 检查器「Seed-Audio 变换」区回归锁（规格 2026-12-31 §8.7 / AC-9）。
 *
 * ① 无回执 ⇒ 不渲染任何 Seed 变换元素（负向）；
 * ② 有回执 ⇒ 列出任务类型 / 轨道 / 字幕 / 用量，定位派生节点按钮调 locateCanvasNodes + 关抽屉；
 * ③ 语种取自 target.assetMeta.audioTransform（锚点 record.metadata 通常不含回执）。
 */

interface InspectorRefs {
  open: Ref<boolean>
  loading: Ref<boolean>
  error: Ref<string | null>
  target: Ref<Record<string, unknown> | null>
  record: Ref<GenerationRecord | null>
}

let inspectorRefs: InspectorRefs

const mocks = vi.hoisted(() => ({
  locateCanvasNodes: vi.fn(async () => {}),
  closeInspector: vi.fn(),
  downloadMediaFile: vi.fn(async () => {}),
}))

vi.mock('vue-router', () => ({ useRoute: () => ({ params: { sessionId: 's1' } }) }))

vi.mock('@/composables/useMediaInspector', async () => {
  const { ref } = await import('vue')
  const refs = {
    open: ref(false),
    loading: ref(false),
    error: ref(null),
    target: ref(null),
    record: ref(null),
    locateNodeHandler: ref(null),
  }
  return {
    useMediaInspector: () => ({
      ...refs,
      closeInspector: mocks.closeInspector,
      probeMedia: vi.fn(),
      locateCanvasNode: vi.fn(),
      locateCanvasNodes: mocks.locateCanvasNodes,
      invalidateRecordCache: vi.fn(),
    }),
    __getInspectorRefs: () => refs,
  }
})

vi.mock('@/services/studio-api', () => ({
  studioApi: {
    getGeneration: vi.fn(async () => ({ data: { data: null } })),
    getGenerationDiagnostic: vi.fn(async () => ({ userMessage: '', code: '', taskKind: '', taskId: '', occurredAt: '' })),
    confirmPlatformFallback: vi.fn(),
    cancelPlatformFallback: vi.fn(),
    probeMedia: vi.fn(),
  },
}))

vi.mock('@/composables/useProviderBootstrap', () => ({
  useProviderBootstrap: () => ({ allChannels: { value: [] } }),
}))

vi.mock('@/composables/useModelHealth', () => ({
  useModelHealth: () => ({ value: { rows: [] } }),
}))

vi.mock('@/composables/useAssetLibrary', () => ({
  saveAssetToLibrary: vi.fn(async () => true),
}))

vi.mock('@/composables/useCanvasMedia', () => ({
  downloadMediaFile: mocks.downloadMediaFile,
  isUpstreamMediaUrl: () => false,
  mediaDownloadName: (_url: string, _kind: string, fallback?: string) => fallback ?? 'file',
  UPSTREAM_MEDIA_DOWNLOAD_HINT: 'hint',
}))

vi.mock('@/services/api-base', () => ({
  getApiBaseUrl: () => 'http://localhost:3001',
  resolveMediaUrl: (u: string) => u,
}))

import MediaInspectorDrawer from './MediaInspectorDrawer.vue'

function recordOf(type: 'video' | 'audio', url: string | null): GenerationRecord {
  return {
    id: 'g1',
    type,
    prompt: 'p',
    status: 'completed',
    url,
    createdAt: '2026-12-31T00:00:00.000Z',
    metadata: '{}',
  } as unknown as GenerationRecord
}

async function openDrawer(
  record: GenerationRecord,
  target: Record<string, unknown>,
): Promise<ReturnType<typeof mount>> {
  const mod = (await import('@/composables/useMediaInspector')) as unknown as {
    __getInspectorRefs: () => InspectorRefs
  }
  inspectorRefs = mod.__getInspectorRefs()
  inspectorRefs.record.value = record
  inspectorRefs.target.value = target
  inspectorRefs.open.value = true
  const wrapper = mount(MediaInspectorDrawer, {
    attachTo: document.body,
    global: {
      stubs: {
        ElDrawer: { template: '<div><slot /></div>' },
        ElAlert: { template: '<div><slot /></div>' },
      },
    },
  })
  await flushPromises()
  return wrapper
}

const separateReceipt = {
  taskType: 'separate_audio',
  recordId: 'rec-sep',
  tracks: [
    { index: 1, url: '/files/t1.mp3', type: '人声', description: '主唱' },
    { index: 2, url: '/files/t2.mp3', type: '伴奏' },
    { index: 3, url: '/files/t3.mp3', type: '鼓' },
  ],
  derivedNodeIds: ['n1', 'n2', 'n3'],
}

beforeEach(() => {
  mocks.locateCanvasNodes.mockClear()
  mocks.closeInspector.mockClear()
  mocks.downloadMediaFile.mockClear()
})

afterEach(() => {
  document.body.innerHTML = ''
  sharedDiagnosticCache.clear()
})

describe('检查器 Seed-Audio 变换区', () => {
  it('无回执 ⇒ 不渲染 Seed 变换区（负向）', async () => {
    const w = await openDrawer(recordOf('audio', '/files/a.mp3'), { nodeId: 'node-1', kind: 'audio' })
    expect(document.body.querySelector('[data-testid="seed-audio-inspector-section"]')).toBeNull()
    expect(document.body.querySelector('[data-testid="seed-audio-inspector-locate"]')).toBeNull()
    w.unmount()
  })

  it('非法回执（缺 taskType）⇒ 不渲染 Seed 变换区', async () => {
    const w = await openDrawer(recordOf('audio', '/files/a.mp3'), {
      nodeId: 'node-1',
      kind: 'audio',
      assetMeta: { seedAudioTransform: { tracks: [{ url: '/files/t1.mp3' }] } },
    })
    expect(document.body.querySelector('[data-testid="seed-audio-inspector-section"]')).toBeNull()
    w.unmount()
  })

  it('分轨回执 ⇒ 列出任务类型与轨道，点击定位派生调 locateCanvasNodes 并关抽屉', async () => {
    const w = await openDrawer(recordOf('audio', '/files/a.mp3'), {
      nodeId: 'node-1',
      kind: 'audio',
      assetMeta: { seedAudioTransform: separateReceipt },
    })
    const section = document.body.querySelector('[data-testid="seed-audio-inspector-section"]')
    expect(section, 'Seed 变换区必须渲染').not.toBeNull()
    const text = section!.textContent ?? ''
    expect(text).toContain('Seed-Audio 变换')
    expect(text).toContain('音频分轨')
    expect(text).toContain('rec-sep')
    expect(section!.querySelectorAll('.media-inspector-seed-row').length).toBe(3)
    expect(text).toContain('轨 1 · 人声 · 主唱')
    expect(text).toContain('轨 2 · 伴奏')
    const locateBtn = document.body.querySelector(
      '[data-testid="seed-audio-inspector-locate"]',
    ) as HTMLButtonElement
    expect(locateBtn).not.toBeNull()
    locateBtn.click()
    await flushPromises()
    expect(mocks.locateCanvasNodes).toHaveBeenCalledTimes(1)
    expect(mocks.locateCanvasNodes).toHaveBeenCalledWith(['n1', 'n2', 'n3'])
    expect(mocks.closeInspector).toHaveBeenCalledTimes(1)
    w.unmount()
  })

  it('翻配回执 ⇒ 显示语种 / 用量时长 / 字幕下载，点击字幕触发下载', async () => {
    const w = await openDrawer(recordOf('video', '/files/dub.mp4'), {
      nodeId: 'node-2',
      kind: 'video',
      assetMeta: {
        seedAudioTransform: {
          taskType: 'dubbing_video',
          videoNodeId: 'nv',
          videoUrl: '/files/dub.mp4',
          tracks: [{ index: 1, url: '/files/t1.mp3', type: '人声' }],
          subtitles: [{ url: '/files/sub.srt', format: 'srt' }],
          subtitlesSource: [{ url: '/files/src.srt', format: 'srt' }],
          usage: { durationMs: 1000, finalDurationMs: 12300 },
          derivedNodeIds: ['nv', 'n1'],
        },
        audioTransform: { taskType: 'dubbing_video', targetLanguage: 'ja' },
      },
    })
    const section = document.body.querySelector('[data-testid="seed-audio-inspector-section"]')!
    const text = section.textContent ?? ''
    expect(text).toContain('视频翻配')
    expect(text).toContain('日语')
    expect(text).toContain('12.3 秒')
    const buttons = Array.from(section.querySelectorAll('button')).map((b) => b.textContent?.trim())
    expect(buttons).toContain('下载成片字幕')
    expect(buttons).toContain('下载源字幕')
    const subBtn = Array.from(section.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === '下载成片字幕',
    ) as HTMLButtonElement
    subBtn.click()
    await flushPromises()
    expect(mocks.downloadMediaFile).toHaveBeenCalledTimes(1)
    const [url, name] = mocks.downloadMediaFile.mock.calls[0] as unknown as [string, string]
    expect(url).toBe('/files/sub.srt')
    expect(name).toBe('成片字幕')
    w.unmount()
  })

  it('无 derivedNodeIds ⇒ 不渲染定位派生按钮（不渲染点了没反应的按钮）', async () => {
    const w = await openDrawer(recordOf('audio', '/files/a.mp3'), {
      nodeId: 'node-1',
      kind: 'audio',
      assetMeta: {
        seedAudioTransform: {
          taskType: 'separate_audio',
          tracks: [{ index: 1, url: '/files/t1.mp3' }],
          derivedNodeIds: [],
        },
      },
    })
    expect(document.body.querySelector('[data-testid="seed-audio-inspector-locate"]')).toBeNull()
    w.unmount()
  })
})
