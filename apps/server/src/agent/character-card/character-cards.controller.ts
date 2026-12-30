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

  /**
   * 会话内全部角色卡绑定（画布渲染锁定边 + 节点锁标记用）。
   *
   * 每条带 `boundVersionNo`（绑定钉住的版本）与 `currentVersionNo`（角色卡当前版本），
   * 前端据此判定版本落后（stale）并转琥珀告警。
   */
  @Get('session-bindings')
  async sessionBindings(
    @Req() req: { user: { sub: string } },
    @Query('sessionId') sessionId: string,
  ) {
    return { code: 0, message: 'ok', data: await this.service.getSessionBindings(req.user.sub, sessionId) }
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
      // ⭐ 三种解绑定位方式（互斥，优先级：edgeId > sourceNodeId > nodeId+slot）
      //   edgeId      —— 删画布上的锁定边时（边是绑定的视图）
      //   sourceNodeId—— 角色卡复合节点被删除时（级联清理，不留悬空绑定）
      //   nodeId+slot —— 既有按槽位解绑路径（保持兼容）
      if (dto?.edgeId) {
        const unbound = await this.service.unbindByEdge(req.user.sub, dto.sessionId, dto.edgeId)
        return { code: 0, message: 'ok', data: { unbound: true, count: unbound } }
      }
      if (dto?.sourceNodeId) {
        const unbound = await this.service.unbindBySourceNode(req.user.sub, dto.sessionId, dto.sourceNodeId)
        return { code: 0, message: 'ok', data: { unbound: true, count: unbound } }
      }
      await this.service.deleteBinding(req.user.sub, dto.sessionId, dto.nodeId, dto.slot ?? 'primary')
      return { code: 0, message: 'ok', data: { unbound: true } }
    }
    return { code: 0, message: 'ok', data: await this.service.bind(req.user.sub, dto) }
  }
}
