/**
 * D2 静态契约：发起生成必须「先解绑旧 generationRecordId」。
 *
 * 生产事故形态（会话 cmx05m9d200a6pb01n0dxfvd7）：重试时节点仍绑旧失败记录，
 * resolveStudioRecord 的 stale 守卫把新记录当旧数据拒收 ⇒ 新 id 不写回、新任务
 * 不挂轮询，节点被旧记录轮询瞬间打回失败。修复 = generateForNode 在分支 dispatch
 * 前统一解绑（intent window），新记录返回后由既有 gate rule 5 采纳绑定。
 *
 * 变异纪律：M1 删掉解绑 patch ⇒ 本文件必须红（已实测：把 patch 注释掉 ⇒ 红；
 * 首版测试因匹配到注释里的代码而假绿，故匹配前必须剥离注释）。
 * 为什么是静态契约：useNodeGeneration 是重响应式 composable，端到端驱动需 mock
 * 全套 deps；仓库已有静态契约测试先例（CanvasPage.gestureWiring.test.ts 等）。
 * 「生成中才轮询」「gate 采纳」等行为语义由 generationPollScope/generationPollGate
 * 的行为级用例承担，本文件只钉「解绑必须在场且在 dispatch 之前」这条结构事实。
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const here = dirname(fileURLToPath(import.meta.url))
const rawSource = readFileSync(join(here, 'useNodeGeneration.ts'), 'utf-8')

/** 剥离行注释与块注释——变异若只是把实现注释掉，测试必须能看见（防假绿）。 */
function stripComments(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .filter((line) => !/^\s*\/\//.test(line))
    .join('\n')
}

const source = stripComments(rawSource)

describe('D2：发起生成前解绑旧 generationRecordId（intent window）', () => {
  const fnStart = source.indexOf('async function generateForNode(')
  const fnEnd = source.indexOf('async function generateImageOrVideo(')

  it('generateForNode 内存在解绑 patch（generationRecordId 置 null）', () => {
    expect(fnStart, 'generateForNode 函数必须存在').toBeGreaterThan(-1)
    const body = source.slice(fnStart, fnEnd > fnStart ? fnEnd : undefined)
    expect(body, 'generateForNode 内必须有 generationRecordId: null 的解绑 patch').toContain(
      'generationRecordId: null',
    )
  })

  it('解绑 patch 先于四个生成分支的 API dispatch（text/audio/image/video 全覆盖）', () => {
    // image/video 的 dispatch 在 generateImageOrVideo（generateForNode 之后），
    // 因此 dispatch 位置取全文件坐标；只要 unbind 位置 < 全部 dispatch 位置，
    // 程序序上解绑必先发生。
    const body = source.slice(fnStart, fnEnd > fnStart ? fnEnd : undefined)
    const relUnbind = body.indexOf('generationRecordId: null')
    expect(relUnbind, 'generateForNode 内必须有解绑 patch').toBeGreaterThan(-1)
    const absUnbind = fnStart + relUnbind
    const markers = [
      ['text', source.indexOf('studioApi.generateText(')],
      ['audio', source.indexOf('studioApi.generateAudio(')],
      ['image', source.indexOf('studioApi.generateImage(')],
      ['video', source.indexOf('studioApi.startVideoGeneration(')],
    ] as const
    for (const [name, at] of markers) {
      expect(at, `${name} 分支 dispatch 必须存在于源码内`).toBeGreaterThan(-1)
      expect(absUnbind, `解绑 patch 必须先于 ${name} 分支 dispatch`).toBeLessThan(at)
    }
  })

  it('解绑 patch 同时清 errorCode / errorMessage（旧失败诊断不得泄漏进新尝试）', () => {
    const body = source.slice(fnStart, fnEnd > fnStart ? fnEnd : undefined)
    const unbindAt = body.indexOf('generationRecordId: null')
    const patchBlock = body.slice(Math.max(0, unbindAt - 400), unbindAt + 400)
    expect(patchBlock).toContain('errorCode: null')
    expect(patchBlock).toContain('errorMessage: null')
  })
})
