import { ValidationPipe } from '@nestjs/common'
import { describe, expect, it } from 'vitest'
import { WebTrendingDto } from './agent-canvas-tools.controller'

const pipe = new ValidationPipe({ transform: true, whitelist: true })

describe('WebTrendingDto（方案 B：runtime 传入 searchResults）', () => {
  it('Tavily 超长 content 入口截断而非 400；未知字段（如 api_key）被 whitelist 剥离', async () => {
    const dto = await pipe.transform(
      {
        userId: 'u1',
        query: 'AI 视频',
        searchResults: [
          { title: 'T', url: 'https://site.example/a', content: 'x'.repeat(3000), api_key: 'must-not-pass' },
        ],
      },
      { type: 'body', metatype: WebTrendingDto },
    )
    expect(dto.searchResults?.[0]?.content).toHaveLength(1000)
    expect(JSON.stringify(dto)).not.toContain('must-not-pass')
    expect(dto.query).toBe('AI 视频')
  })

  it('searchResults 超过 20 项被拒（防内部 HTTP 载荷放大）', async () => {
    await expect(
      pipe.transform(
        { userId: 'u1', searchResults: Array.from({ length: 21 }, () => ({ url: 'https://x.test' })) },
        { type: 'body', metatype: WebTrendingDto },
      ),
    ).rejects.toThrow()
  })
})
