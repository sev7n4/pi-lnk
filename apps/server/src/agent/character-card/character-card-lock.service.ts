/**
 * 角色卡确定性锁定注入（spec 2026-12-29-character-card-lock-design §5）。
 *
 * 唯一裁决逻辑在 shared `resolveCharacterLockInjection`；本服务只负责从 DB 读绑定与
 * 不可变版本快照，并以既有数据面形态（localRefs / prompt / audioVoice / audioRoles）
 * 写回节点。无绑定时恒返回 `{ applied: true }` 且不改任何字段（零回归）。
 */
import { BadRequestException, Injectable } from '@nestjs/common'
import { resolveCharacterLockInjection, type LocalRefBinding } from '@lnkpi/shared'
import type { CharacterCardBindingRow, CharacterCardLockSnapshot } from './character-card.repository.js'

export interface CharacterCardLockDeps {
  findBindingsForNode(userId: string, sessionId: string, nodeId: string): Promise<CharacterCardBindingRow[]>
  loadBindingSnapshots(userId: string, bindings: CharacterCardBindingRow[]): Promise<CharacterCardLockSnapshot[] | null>
  maxImageRefsForModel(modelKey?: string): number
}

export interface CharacterCardLockApplied {
  applied: true
  localRefs?: LocalRefBinding[]
  audioVoice?: string
  audioRoles?: Array<{ role: string; voice: string }>
  prompt?: string
}

export type CharacterCardLockPatch = CharacterCardLockApplied | { applied: false; reason: string }

/** 保守模型参考图上限：agnes 原生单图参考；其余默认 4（宁可显式拒绝，绝不静默丢角色）。 */
export function defaultMaxImageRefsForModel(modelKey?: string): number {
  const key = String(modelKey ?? '')
  if (/agnes/i.test(key)) return 1
  return 4
}

@Injectable()
export class CharacterCardLockService {
  constructor(private readonly deps: CharacterCardLockDeps) {}

  applyAtPropose(userId: string, sessionId: string, node: any): Promise<CharacterCardLockPatch> {
    return this.resolve(userId, sessionId, node)
  }

  verifyAtStart(userId: string, sessionId: string, node: any): Promise<CharacterCardLockPatch> {
    return this.resolve(userId, sessionId, node)
  }

  private async resolve(userId: string, sessionId: string, node: any): Promise<CharacterCardLockPatch> {
    const bindings = await this.deps.findBindingsForNode(userId, sessionId, String(node?.id ?? ''))
    if (!bindings || bindings.length === 0) return { applied: true }

    const snapshots = await this.deps.loadBindingSnapshots(userId, bindings)
    if (!snapshots || snapshots.length !== bindings.length) {
      return { applied: false, reason: '绑定版本缺失或归属不匹配，拒绝生成' }
    }

    const modelKey =
      typeof node?.data?.imageModel === 'string'
        ? node.data.imageModel
        : typeof node?.data?.videoModel === 'string'
          ? node.data.videoModel
          : undefined
    const castRoles = Array.isArray(node?.data?.audioRoles)
      ? (node.data.audioRoles as Array<{ role: string; voice: string }>)
      : undefined
    const result = resolveCharacterLockInjection({
      bindings: snapshots,
      prompt: String(node?.data?.prompt ?? node?.data?.content ?? ''),
      // DeliveryPlan.beats 是 string[] 而非 AnchorSegment[]，由 checkAnchorPhraseCoverage 从时间标记自动切分
      modelCaps: { maxImageRefs: this.deps.maxImageRefsForModel(modelKey) },
      castRoles,
    })
    if (!result.ok) return { applied: false, reason: result.reason }

    // 视频 generateAudio 与 TTS 音色二选一（既有纪律），双重人声显式报错
    if (node?.type === 'video' && node?.data?.videoSettings?.generateAudio === true && result.voice) {
      return {
        applied: false,
        reason:
          '视频已开启 generateAudio，同时绑定角色卡 TTS 音色会造成双重人声；请关闭视频 generateAudio 或解除角色卡音色绑定。',
      }
    }

    return {
      applied: true,
      localRefs: result.referenceImages.map(
        (url, i) =>
          ({
            id: `character_card:${snapshots[i].slot}`,
            mediaType: 'image',
            sourceKind: 'asset',
            label: `角色卡 ${snapshots[i].slot.replace(/^cast:/, '')} 三视图设定图`,
            url,
          }) satisfies LocalRefBinding,
      ),
      prompt: result.promptWithAnchor,
      audioVoice: result.voice,
      ...(result.roles ? { audioRoles: result.roles } : {}),
    }
  }
}

export function assertLockApplied(patch: CharacterCardLockPatch): Exclude<
  CharacterCardLockPatch,
  { applied: false }
> {
  if (!patch.applied) throw new BadRequestException(`角色卡锁定校验失败：${patch.reason}`)
  return patch
}
