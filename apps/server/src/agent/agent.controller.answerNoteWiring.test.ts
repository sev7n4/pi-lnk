import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const src = readFileSync(new URL('./agent.controller.ts', import.meta.url), 'utf8')

/**
 * 审核回路：前端与 runtime 都支持 note，但 Nest ValidationPipe({whitelist:true})
 * 会静默剥掉未装饰字段。DTO 必须带装饰器，否则用户修改意见在服务端整链消失。
 */
describe('AnswerPendingDto note 白名单守卫', () => {
  it('note 字段必须带 @IsOptional 与 @IsString（否则被 whitelist 静默剥离）', () => {
    const start = src.indexOf('class AnswerPendingDto {')
    const end = src.indexOf('\n}', start)
    expect(start).toBeGreaterThan(-1)
    const dto = src.slice(start, end)
    const noteAt = dto.indexOf('note?: string')
    expect(noteAt).toBeGreaterThan(-1)
    const before = dto.slice(Math.max(0, noteAt - 160), noteAt)
    expect(before).toContain('@IsOptional()')
    expect(before).toContain('@IsString()')
  })

  it('handler 必须把 dto.note 传给 service', () => {
    const handler = src.slice(
      src.indexOf("async answerPending("),
      src.indexOf("async answerPending(") + 1200,
    )
    expect(handler).toContain('note: dto.note')
  })
})
