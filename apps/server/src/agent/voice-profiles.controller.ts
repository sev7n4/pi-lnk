/**
 * 用户侧音色台账只读端点（spec 2026-12-31-character-card-edit-state-and-governance-design.md §5.1）。
 *
 * 复用 `VoiceProfileRecord` 既有台账与 `CharacterCardService.assertVoiceOwner` 同一条
 * compliance 口径：cloned 音色无合规 uploads refUrl 留痕的不下发，避免选到后建卡失败。
 * 零新表、零写路径 —— 音色登记仍只由 agent 的 clone_voice / design_voice 经 internal 端点完成。
 */
import { Controller, Get, Req, UseGuards } from '@nestjs/common'
import { parseUploadRefPath } from '@lnkpi/shared'
import { AuthGuard } from '../auth/auth.guard.js'
// ⛔ 必须是**值导入**：Nest 依赖 `emitDecoratorMetadata` 反射出的构造参数类型来解析 DI。
// `import type` 会在编译期擦除类引用 ⇒ 反射只拿到 `Function` ⇒ 容器启动报
// "Nest can't resolve dependencies of the VoiceProfilesController (?)"。
// 判据：apps/server/src/agent/nest-di-type-import.guard.test.ts
import { PrismaService } from '../prisma/prisma.service.js'

@Controller('voice-profiles')
@UseGuards(AuthGuard)
export class VoiceProfilesController {
  constructor(private readonly prisma: PrismaService) {}

  @Get()
  async list(@Req() req: { user: { sub: string } }) {
    const rows = await this.prisma.voiceProfileRecord.findMany({
      where: { userId: req.user.sub },
      orderBy: { createdAt: 'desc' },
    })
    const data = rows
      .filter((r: any) => {
        if (r.source !== 'cloned') return true
        const ref = String(r.refUrl ?? '').trim()
        return Boolean(parseUploadRefPath(ref) ?? /^\/uploads\/([^/]+)\/([^/?#]+)/.exec(ref))
      })
      .map((r: any) => ({
        profileId: r.profileId,
        profileName: r.profileName,
        displayName: r.displayName,
        source: r.source,
        refUrl: r.refUrl ?? null,
        createdAt: r.createdAt,
      }))
    return { code: 0, message: 'ok', data }
  }
}
