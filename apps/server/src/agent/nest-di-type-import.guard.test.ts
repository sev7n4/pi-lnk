/**
 * Nest DI 类型导入守卫。
 *
 * 事故背景（2026-12-31 生产 P0）：PR #1198 新增 `VoiceProfilesController`，
 * 其 `PrismaService` 用 `import type { PrismaService }` 导入。
 *
 * 根因：`apps/server/tsconfig.json` 开启 `emitDecoratorMetadata: true`，
 * Nest 靠**运行时反射出的构造参数类型**解析依赖注入；而 `import type` 是
 * **纯类型导入**，编译后类引用被完全擦除 ⇒ 反射拿到的元数据是 `Function`
 * 而不是 `PrismaService` ⇒ 容器启动即报
 * `Nest can't resolve dependencies of the VoiceProfilesController (?)`
 * ⇒ 容器崩溃循环、生产 API 全挂（该次部署实测 28 次重启、health 全失败）。
 *
 * ⛔ 为什么 `tsc --noEmit` 抓不到：类型层面 `import type` 完全合法，
 * 报错只发生在**运行时反射**阶段 ⇒ 静态类型检查全绿而生产崩溃。
 * ⇒ 必须有这条**源码级静态判据**。
 *
 * 判据语义：对每个带 `@Controller` / `@Injectable` 装饰器且**用构造器注入**
 * （即存在 `constructor(...)` 参数）的类，若其构造参数的类型名出现在
 * 同文件的 `import type { ... }` 列表中 ⇒ 判红。
 *
 * 变异自检：把任一构造注入依赖改回 `import type` ⇒ 本判据必红。
 */
import { describe, expect, it } from 'vitest'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'

const SRC_ROOT = new URL('..', import.meta.url).pathname

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name.startsWith('.')) continue
    const full = join(dir, name)
    if (statSync(full).isDirectory()) walk(full, out)
    else if (full.endsWith('.ts') && !full.endsWith('.d.ts') && !full.endsWith('.test.ts')) out.push(full)
  }
  return out
}

/** 收集同文件里所有 `import type { A, B }` / `import type X from` 的类型名。 */
function typeOnlyImportedNames(src: string): Set<string> {
  const names = new Set<string>()
  const named = /import\s+type\s*\{([^}]*)\}\s*from/g
  for (const m of src.matchAll(named)) {
    for (const part of (m[1] ?? '').split(',')) {
      const n = part.trim().split(/\s+as\s+/).pop()?.trim()
      if (n) names.add(n)
    }
  }
  const def = /import\s+type\s+([A-Za-z_$][\w$]*)\s+from/g
  for (const m of src.matchAll(def)) names.add(m[1]!)
  return names
}

/**
 * 取某个类的构造器参数类型名。
 *
 * ⛔ 只统计**没有 `@Inject(...)` 显式令牌**的参数：
 * 带 `@Inject(TOKEN)` 的参数由令牌决定解析目标（如 `STORAGE_ADAPTER` 接口），
 * 不依赖运行时类引用 ⇒ `import type` 对它是安全的（既有 `AuthService` 即如此）。
 */
function constructorParamTypes(src: string, className: string): string[] {
  const clsIdx = src.indexOf(`class ${className}`)
  if (clsIdx < 0) return []
  const ctorIdx = src.indexOf('constructor(', clsIdx)
  if (ctorIdx < 0) return []
  const open = src.indexOf('(', ctorIdx)
  let depth = 0
  let end = open
  for (let i = open; i < src.length; i += 1) {
    const ch = src[i]
    if (ch === '(') depth += 1
    else if (ch === ')') {
      depth -= 1
      if (depth === 0) { end = i; break }
    }
  }
  const params = src.slice(open + 1, end)
  const types: string[] = []
  for (const raw of params.split(',')) {
    if (raw.includes('@Inject(')) continue
    const m = raw.match(/:\s*([A-Za-z_$][\w$.]*)/)
    if (m) types.push(m[1]!.split('.').pop()!)
  }
  return types
}

describe('Nest DI 类型导入守卫（import type ⇒ 运行时反射丢类引用 ⇒ 容器起不来）', () => {
  it('构造注入依赖不得来自 `import type` 导入', () => {
    const offenders: string[] = []
    for (const file of walk(SRC_ROOT)) {
      const src = readFileSync(file, 'utf8')
      if (!/@(Controller|Injectable)\(/.test(src)) continue
      const typeOnly = typeOnlyImportedNames(src)
      if (typeOnly.size === 0) continue
      const classNames = [
        ...src.matchAll(/export\s+class\s+([A-Za-z_$][\w$]*)/g),
        ...src.matchAll(/class\s+([A-Za-z_$][\w$]*)/g),
      ].map((m) => m[1]!)
      const seen = new Set<string>()
      for (const cn of classNames) {
        if (seen.has(cn)) continue
        seen.add(cn)
        for (const t of constructorParamTypes(src, cn)) {
          if (typeOnly.has(t)) {
            offenders.push(`${file.replace(SRC_ROOT, '')} :: ${cn} :: ${t}`)
          }
        }
      }
    }
    expect(
      offenders,
      `以下类用构造器注入来自 \`import type\` 的依赖 —— 编译后类引用被擦除，Nest 反射只拿到 Function，容器启动即崩：\n${offenders.join('\n')}`,
    ).toEqual([])
  })
})
