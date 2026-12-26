import { Body, Controller, Delete, Get, Headers, Inject, Optional, Param, Patch, Post, Put, Req, UseGuards } from '@nestjs/common'
import { JwtService } from '@nestjs/jwt'
import { ArrayMaxSize, IsArray, IsOptional, IsString } from 'class-validator'
import { AuthGuard } from '../auth/auth.guard'
import { SessionsService } from './sessions.service'

class CreateSessionDto {
  @IsOptional()
  @IsString()
  title?: string
}

class UpdateSessionDto {
  @IsOptional()
  @IsString()
  title?: string

  @IsOptional()
  canvasData?: unknown
}

/** P1-C C1a：PATCH /sessions/:id/canvas 载荷。阶段 1 形状不变，clientId 走 header 不进 DTO。 */
export class PatchCanvasDto {
  @IsArray()
  @ArrayMaxSize(200)
  ops!: unknown[]
}

class BatchDeleteSessionsDto {
  @IsArray()
  @IsString({ each: true })
  ids!: string[]
}

@Controller('sessions')
export class SessionsController {
  constructor(
    @Inject(SessionsService) private readonly sessionsService: SessionsService,
    @Optional() @Inject(JwtService) private readonly jwtService?: JwtService,
  ) {}

  @Post()
  @UseGuards(AuthGuard)
  async create(@Req() req: { user: { sub: string } }, @Body() dto: CreateSessionDto) {
    const data = await this.sessionsService.create(req.user.sub, dto.title)
    return { code: 0, message: 'ok', data }
  }

  @Get()
  @UseGuards(AuthGuard)
  async findAll(@Req() req: { user: { sub: string } }) {
    const data = await this.sessionsService.findAll(req.user.sub)
    return { code: 0, message: 'ok', data }
  }

  @Post('batch-delete')
  @UseGuards(AuthGuard)
  async removeMany(@Req() req: { user: { sub: string } }, @Body() dto: BatchDeleteSessionsDto) {
    const data = await this.sessionsService.removeMany(req.user.sub, dto.ids)
    return { code: 0, message: 'ok', data }
  }

  /**
   * 公开回放读：仅属主（已验签 JWT）拿全量 canvasData，其余返回公开投影，
   * 既不打断 `/replay/:sessionId` 的匿名/跨账号访问，也不泄漏画布内容。
   */
  @Get(':id')
  async findOne(@Param('id') id: string, @Req() req?: { headers?: Record<string, string | undefined> }) {
    const viewerUserId = await this.optionalUserId(req)
    const data = await this.sessionsService.findOneForViewer(id, viewerUserId)
    return { code: 0, message: 'ok', data }
  }

  private async optionalUserId(req?: { headers?: Record<string, string | undefined> }): Promise<string | null> {
    if (!this.jwtService) return null
    const auth = req?.headers?.authorization
    if (typeof auth !== 'string') return null
    const [type, token] = auth.split(' ')
    if (type !== 'Bearer' || !token) return null
    try {
      const payload = await this.jwtService.verifyAsync<{ sub?: string }>(token)
      return typeof payload?.sub === 'string' ? payload.sub : null
    } catch {
      return null
    }
  }

  @Put(':id')
  @UseGuards(AuthGuard)
  async update(
    @Param('id') id: string,
    @Req() req: { user: { sub: string } },
    @Body() dto: UpdateSessionDto,
  ) {
    const data = await this.sessionsService.update(id, req.user.sub, dto)
    return { code: 0, message: 'ok', data }
  }

  /** P1-C C1a：ops 级画布写主通道（整份 PUT 进入弃用期打点观测）。 */
  @Patch(':id/canvas')
  @UseGuards(AuthGuard)
  async patchCanvas(
    @Param('id') id: string,
    @Req() req: { user: { sub: string } },
    @Body() dto: PatchCanvasDto,
    @Headers('x-lnkpi-canvas-client') clientId?: string,
  ) {
    const data = await this.sessionsService.patchCanvas(id, req.user.sub, dto.ops, clientId ?? 'unknown')
    return { code: 0, message: 'ok', data }
  }

  @Delete(':id')
  @UseGuards(AuthGuard)
  async remove(@Param('id') id: string, @Req() req: { user: { sub: string } }) {
    const data = await this.sessionsService.remove(id, req.user.sub)
    return { code: 0, message: 'ok', data }
  }

  @Post(':id/duplicate')
  @UseGuards(AuthGuard)
  async duplicate(@Param('id') id: string, @Req() req: { user: { sub: string } }) {
    const data = await this.sessionsService.duplicate(req.user.sub, id)
    return { code: 0, message: 'ok', data }
  }
}
