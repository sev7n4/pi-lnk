/** pi-runtime → Nest 角色卡 CRUD internal 端点（spec §6.1）。
 *  userId 由 DTO 必填提供，但服务端仍按 Session.userId / VoiceProfileRecord.userId 复核归属。
 */
import { Body, Controller, Post, UseGuards } from '@nestjs/common'
import { AgentInternalGuard } from '../agent-internal.guard.js'
import { CharacterCardService } from './character-card.service.js'

@Controller('agent/internal/character-cards')
@UseGuards(AgentInternalGuard)
export class CharacterCardController {
  constructor(private readonly service: CharacterCardService) {}

  @Post('list')
  async list(@Body() dto: { userId: string; status?: string }) {
    return { code: 0, message: 'ok', data: await this.service.list(dto.userId, dto.status) }
  }

  @Post('get')
  async get(@Body() dto: { userId: string; cardId: string }) {
    return { code: 0, message: 'ok', data: await this.service.get(dto.userId, dto.cardId) }
  }

  @Post('create')
  async create(@Body() dto: { userId: string; name: string; alias?: string; snapshot: any }) {
    return { code: 0, message: 'ok', data: await this.service.create(dto.userId, dto) }
  }

  @Post('update')
  async update(@Body() dto: { userId: string; cardId: string; name?: string; alias?: string; snapshot?: any }) {
    return { code: 0, message: 'ok', data: await this.service.update(dto.userId, dto.cardId, dto) }
  }

  @Post('delete')
  async delete(@Body() dto: { userId: string; cardId: string }) {
    return { code: 0, message: 'ok', data: await this.service.delete(dto.userId, dto.cardId) }
  }

  @Post('bind')
  async bind(@Body() dto: { userId: string; sessionId: string; nodeId: string; slot?: string; cardVersionId: string }) {
    return { code: 0, message: 'ok', data: await this.service.bind(dto.userId, dto) }
  }
}
