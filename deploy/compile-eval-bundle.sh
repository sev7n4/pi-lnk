#!/usr/bin/env bash
# 编译 L1 回归一次性 ESM bundle（runner 上执行，产物经 tar 传入 pi-runtime pod）。
#
# 为什么不用项目 tsconfig：eval 源码与生产 loader 只依赖 node 内置模块，
# 需要打成自包含目录随 tgz 入 pod，不带 node_modules。
#
# ⭐ 两条硬判据（2026-12-23 首次真实 dispatch 抓到的 CI-only 缺陷）：
#   1. 必须显式 `--types node --typeRoots services/pi-runtime/node_modules/@types`：
#      直接给 tsc 传文件列表会脱离 tsconfig，CI runner 仓库根没有 @types/node，
#      本地因历史安装恰好有而掩盖，CI 上会报 TS2307/TS2580/TS2503 一大片。
#   2. 必须排除 `*.test.ts`：裸 glob `src/eval/*.ts` 会把测试文件编进 bundle，
#      既污染产物又引入 node:test 类型依赖。
#
# 注入点（供 scripts/verify-eval-regression-gate.sh 离线桩验）：
#   TSC        默认 services/pi-runtime/node_modules/.bin/tsc
#   TYPES_ROOT 默认 services/pi-runtime/node_modules/@types
set -euo pipefail

BUNDLE="${1:?usage: compile-eval-bundle.sh <bundle-dir>}"
TSC="${TSC:-services/pi-runtime/node_modules/.bin/tsc}"
TYPES_ROOT="${TYPES_ROOT:-services/pi-runtime/node_modules/@types}"

mkdir -p "$BUNDLE/prompt-registry/rules" "$BUNDLE/deploy"

FILES=()
for f in services/pi-runtime/src/eval/*.ts; do
  case "$f" in *.test.ts) continue ;; esac
  FILES+=("$f")
done
(( ${#FILES[@]} > 0 )) || { echo "::error::未找到 eval 源文件" >&2; exit 1; }

# ⚠️ 必须是 ESM + 包内 package.json {"type":"module"}：
#   registry.ts 用了 import.meta.url（P2 修 __dirname 死代码引入），
#   runbook §3.4 的 --module commonjs 会报 TS1343。
"$TSC" "${FILES[@]}" \
  --outDir "$BUNDLE" --rootDir services/pi-runtime/src \
  --module es2022 --target es2022 --moduleResolution node \
  --skipLibCheck --esModuleInterop --types node --typeRoots "$TYPES_ROOT"

"$TSC" apps/server/src/agent/pi-runtime/prompt-registry.loader.ts \
       apps/server/src/agent/pi-runtime/prompt-registry.fallback.ts \
  --outDir "$BUNDLE" --rootDir apps/server/src/agent/pi-runtime \
  --module es2022 --target es2022 --moduleResolution node \
  --skipLibCheck --esModuleInterop --types node --typeRoots "$TYPES_ROOT"

printf '{"type":"module"}\n' > "$BUNDLE/package.json"
cp prompt-registry/MANIFEST.yaml "$BUNDLE/prompt-registry/"
cp prompt-registry/rules/*.md "$BUNDLE/prompt-registry/rules/"
cp deploy/eval-regression.sh deploy/eval-run-in-pod.sh "$BUNDLE/deploy/"
