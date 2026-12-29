import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  clampVideoGenerationInput,
  resolveNodeRefs,
  resolveVideoModelProfile,
  type LocalRefBinding,
} from '@lnkpi/shared'
import { CharacterCardLockService } from './character-card-lock.service.js'

const ANCHOR = '林晚，二十五六岁，茶褐色齐耳短发，左眼下泪痣，米色风衣，肩背旧帆布袋，肤色偏白，指甲修剪整齐，走路时习惯把右手插在风衣口袋里，说话语速偏慢且尾音放轻，整体气质安静克制。'
const TURNAROUND_URL = 'https://cdn.example.com/linwan/v1.png'
const SNAP = { slot: 'primary', cardVersionId: 'v1', turnaroundUrl: TURNAROUND_URL, voiceProfileId: 'vp-linwan-1', anchorPhrase: ANCHOR }

// ⚠️ 路径必须相对**测试文件自身**（import.meta.url），不能用 process.cwd()：
//   本仓 server 定向测试的约定 cwd = apps/server（`pnpm --filter @lnkpi/server exec vitest run ...`），
//   用 cwd 拼仓库根路径会在包内跑时指向不存在的 apps/server/apps/server/... ⇒ 读文件直接 ENOENT。
const SRC = readFileSync(new URL('../agent-canvas-tools.service.ts', import.meta.url), 'utf8')

function methodBody(name: string): string {
  const start = SRC.indexOf(`  async ${name}(`)
  expect(start, `method ${name} missing`).toBeGreaterThan(0)
  const rest = SRC.slice(start + 1)
  // 下一个同级方法起点（两空格缩进 + async）
  const end = rest.indexOf('\n  async ', 1)
  return end > 0 ? rest.slice(0, end) : rest
}

describe('角色卡锁定注入 → 生成消费面接线', () => {
  it('proposeGeneration 与三个 start*Generation 均真实调用 characterCardLock', () => {
    expect(methodBody('proposeGeneration')).toContain('characterCardLock.applyAtPropose')
    expect(methodBody('startImageGeneration')).toContain('characterCardLock.verifyAtStart')
    expect(methodBody('startVideoGeneration')).toContain('characterCardLock.verifyAtStart')
    expect(methodBody('startAudioGeneration')).toContain('characterCardLock.verifyAtStart')
  })

  it('从绑定表 → localRefs → resolveNodeRefs → 视频参考图恰好 1 条 turnaroundUrl', async () => {
    const svc = new CharacterCardLockService({
      findBindingsForNode: async () => [{ id: 'b1', userId: 'u1', sessionId: 's1', nodeId: 'n1', slot: 'primary', cardVersionId: 'v1' }],
      loadBindingSnapshots: async () => [SNAP],
      maxImageRefsForModel: () => 4,
    } as any)
    const patch = await svc.verifyAtStart('u1', 's1', {
      id: 'n1', type: 'image', data: { prompt: '林晚在雨中转身。' },
    })
    expect(patch.applied).toBe(true)
    if (!patch.applied) return
    const refs = resolveNodeRefs({
      targetNodeId: 'n1',
      targetType: 'image',
      nodes: [{ id: 'n1', type: 'image', data: { localRefs: patch.localRefs } }],
      edges: [],
      localRefs: patch.localRefs as LocalRefBinding[],
    })
    const urls = refs.filter((r) => !r.stale && r.mediaType === 'image').map((r) => r.payload.url)
    expect(urls).toEqual([TURNAROUND_URL])

    const profile = resolveVideoModelProfile('seedance-2.0', 'seedance-2.0')
    const clamped = clampVideoGenerationInput(profile, {
      duration: 5,
      aspectRatio: '16:9',
      resolution: '720p',
      referenceImages: urls,
      referenceVideos: [],
      referenceAudios: [],
    })
    expect(clamped.referenceImages).toEqual([TURNAROUND_URL])
    expect(patch.audioVoice).toBe(SNAP.voiceProfileId)
  })
})
