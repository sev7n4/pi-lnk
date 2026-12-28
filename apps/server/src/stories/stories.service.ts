import { Inject, Injectable, NotFoundException } from '@nestjs/common'
import { PrismaService } from '../prisma/prisma.service'

@Injectable()
export class StoriesService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  /**
   * 列表（**可选**按 `sessionId` 过滤）。
   *
   * ⚠️ P3-M1 复审 F3：纯增量改动 —— 缺省（不传 `sessionId`）时 where 只有 `userId`
   *    ⇒ 行为与改动前**逐字段一致**（StoriesPage 零回归）。
   *    传 `sessionId` 时追加 `sessionId` 条件，供「某画布是否归属剧情项目」判定
   *    做**过滤查询**（避免每次开画布全量拉取该用户所有 Story）。
   */
  async list(userId: string, opts?: { sessionId?: string }) {
    const sessionId = opts?.sessionId?.trim() ? opts.sessionId.trim() : undefined
    return this.prisma.story.findMany({
      where: sessionId ? { userId, sessionId } : { userId },
      orderBy: { updatedAt: 'desc' },
    })
  }

  async create(userId: string, data: { title: string; synopsis?: string; episodeCount?: number }) {
    // 2026-10-17 prompt 节点下线（PR feat/prompt-node-decommission）：剧集种子节点
    // 由 prompt-1（type:'prompt'）改为 text-1（type:'text'）——prompt 节点已退出
    // NODE_TYPES 白名单与创建入口，种子若继续种 prompt 会被画布动作链路静默丢弃。
    const session = await this.prisma.session.create({
      data: {
        userId,
        title: data.title,
        canvasData: JSON.stringify({
          nodes: [{
            id: 'text-1',
            type: 'text',
            position: { x: 250, y: 100 },
            data: { prompt: data.synopsis ?? data.title },
          }],
          edges: [],
        }),
      },
    })

    return this.prisma.story.create({
      data: {
        userId,
        title: data.title,
        synopsis: data.synopsis ?? '',
        sessionId: session.id,
        episodeCount: data.episodeCount ?? 1,
        coverUrl: 'https://images.unsplash.com/photo-1614850523459-c2f4c699c52e?w=800&q=80',
      },
    })
  }

  async findOne(id: string, userId?: string) {
    const story = await this.prisma.story.findUnique({ where: { id } })
    if (!story) throw new NotFoundException('故事不存在')
    if (userId && story.userId !== userId) throw new NotFoundException('故事不存在')
    return story
  }
}
