import { realpathSync } from "node:fs"
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path"

/**
 * 解析 candidate 的真实路径：整条路径不存在时（典型如 write_file 新建文件），
 * 上溯到最近存在祖先取其真实路径，再拼回剩余段。
 * 这样 symlink 逃逸仍会被 realpath 解析出来，而不存在的新建目标可正常放行。
 */
function resolveRealPathAllowingMissingTail(target: string): string {
  let current = resolve(target)
  const tail: string[] = []
  while (true) {
    try {
      return join(realpathSync(current), ...tail)
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err
      const parent = dirname(current)
      if (parent === current) throw err
      tail.unshift(basename(current))
      current = parent
    }
  }
}

/**
 * 把 candidate 与 root 都解析为真实路径后，确认 candidate 没有逃出 root。
 * 逃出时抛出错误；否则返回归一化后的真实路径。
 */
export function assertPathInsideRoot(root: string, candidate: string): string {
  const rootReal = realpathSync(resolve(root))
  const candidateReal = resolveRealPathAllowingMissingTail(candidate)
  const rel = relative(rootReal, candidateReal)
  if (rel.startsWith("..") || isAbsolute(rel)) throw new Error("path outside connector root")
  return candidateReal
}
