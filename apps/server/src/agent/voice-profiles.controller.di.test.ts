/**
 * `VoiceProfilesController` 的 **真实 Nest DI 解析**判据。
 *
 * 事故背景（2026-12-31 生产 P0，PR #1198）：该 controller 用
 * `import type { PrismaService }` 导入 ⇒ 编译后类引用被擦除 ⇒
 * `emitDecoratorMetadata` 反射出的构造参数类型是 `Function` ⇒
 * 容器启动报 `Nest can't resolve dependencies of the VoiceProfilesController (?)`
 * ⇒ 容器崩溃循环、生产 API 全挂。
 *
 * ⛔ 为什么既有 `voice-profiles.controller.test.ts` 抓不到：它直接
 * `new VoiceProfilesController(prisma as any)`，**绕过 Nest 容器与反射**，
 * ⇒ DI 解析路径根本没被测到。
 *
 * ⇒ 本判据用 Nest 的 `Test.createTestingModule` 真跑一次依赖解析：
 * 能实例化 ⇒ DI 元数据完好；报 "can't resolve dependencies" ⇒ 复发。
 */
import { describe, expect, it } from 'vitest'
import { Test } from '@nestjs/testing'
import { JwtService } from '@nestjs/jwt'
import { VoiceProfilesController } from './voice-profiles.controller.js'

describe('VoiceProfilesController — Nest DI 解析判据（2026-12-31 生产 P0 回归锁）', () => {
  it('容器能解析并实例化该 controller（构造注入依赖必须是运行时类引用）', async () => {
    const prisma = {
      voiceProfileRecord: { findMany: async () => [] },
    }
    const moduleRef = await Test.createTestingModule({
      controllers: [VoiceProfilesController],
      providers: [
        { provide: (await import('../prisma/prisma.service.js')).PrismaService, useValue: prisma },
        // controller 上的 @UseGuards(AuthGuard) 会在容器解析期一并实例化 guard。
        { provide: JwtService, useValue: { verify: () => ({ sub: 'u1' }) } },
      ],
    }).compile()

    expect(() => moduleRef.get(VoiceProfilesController)).not.toThrow()
  })
})
