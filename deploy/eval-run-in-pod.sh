#!/bin/sh
# 在 pi-runtime pod 内启动 L1 回归：装载一次性凭据 → 清理 → 调分流脚本。
# 随 eval.tgz 一起传入，不由镜像携带；调用方只传运行目录与白名单校验后的 CLI 参数。
set -u

RUN_DIR="$1"
shift
cd "$RUN_DIR" || exit 2

# eval.env 由 stdin 单独传入，权限 600；读取后立即删除，不留明文凭据。
if [ -f eval.env ]; then
  while IFS= read -r line; do
    [ -n "$line" ] && export "$line"
  done < eval.env
  rm -f eval.env
fi

EVAL_CLI_JS="$RUN_DIR/eval/cli.js" \
PI_RUNTIME_URL="${PI_RUNTIME_URL:-http://127.0.0.1:8100}" \
PI_EVAL_LOADER_PATH="$RUN_DIR/prompt-registry.loader.js" \
PI_RUNTIME_REGISTRY_ROOT="$RUN_DIR/prompt-registry" \
exec bash deploy/eval-regression.sh "$@"
