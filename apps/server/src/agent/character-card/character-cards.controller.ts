/** 用户侧角色卡端点（AuthGuard，userId 只取 req.user.sub）。
 *  与 P0 `/agent/internal/character-cards/*` 共享 CharacterCardService，零规则复刻。
 */
import { Body, Controller, Get, Param, Post, Query, Req, UseGuards } from '@nestjs/common'
import { AuthGuard } from '../../auth/auth.guard.js'
import { CharacterCardService } from './character-card.service.js'

@Controller('character-cards')
@UseGuards(AuthGuard)
export class CharacterCardsController {
  constructor(private readonly service: CharacterCardService) {}

  @Get()
  async list(@Req() req: { user: { sub: string } }, @Query('status') status?: string) {
    return { code: 0, message: 'ok', data: await this.service.list(req.user.sub, status) }
  }

  @Get('binding')
  async nodeBindings(
    @Req() req: { user: { sub: string } },
    @Query('sessionId') sessionId: string,
    @Query('nodeId') nodeId: string,
  ) {
    return { code: 0, message: 'ok', data: await this.service.getNodeBindings(req.user.sub, sessionId, nodeId) }
  }

  @Get('impact/:id')
  async impact(@Req() req: { user: { sub: string } }, @Param('id') id: string) {
    return { code: 0, message: 'ok', data: await this.service.getImpact(req.user.sub, id) }
  }

  @Get(':id')
  async get(@Req() req: { user: { sub: string } }, @Param('id') id: string) {
    return { code: 0, message: 'ok', data: await this.service.get(req.user.sub, id) }
  }

  @Post()
  async create(@Req() req: { user: { sub: string } }, @Body() dto: any) {
    return { code: 0, message: 'ok', data: await this.service.create(req.user.sub, dto) }
  }

  @Post(':id/update')
  async update(@Req() req: { user: { sub: string } }, @Param('id') id: string, @Body() dto: any) {
    return { code: 0, message: 'ok', data: await this.service.update(req.user.sub, id, dto) }
  }

  @Post(':id/delete')
  async delete(@Req() req: { user: { sub: string } }, @Param('id') id: string) {
    return { code: 0, message: 'ok', data: await this.service.delete(req.user.sub, id) }
  }

  @Post('bind')
  async bind(@Req() req: { user: { sub: string } }, @Body() dto: any) {
    if (dto?.action === 'unbind') {
      await this.service.deleteBinding(req.user.sub, dto.sessionId, dto.nodeId, dto.slot ?? 'primary')
      return { code: 0, message: 'ok', data: { unbound: true } }
    }
    return { code: 0, message: 'ok', data: await this.service.bind(req.user.sub, dto) }
  }
}
