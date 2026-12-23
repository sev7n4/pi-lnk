#!/usr/bin/env bash
# L1 行为回归退出码分流（唯一实现点）。
#
# 契约锚：`services/pi-runtime/src/eval/cli.ts` 的退出码表——
#   0 = 全过；1 = 有 case fail（行为退化，卡闸）；2 = 环境退化（不卡闸）。
# 本脚本把 2 与 1 严格分开：把「上游 429 / 凭据错 / 画布预检失败」当成
# 「行为退化」会让每次限流都误阻塞，并引导人去改本来正确的提示词。
#
# `--strict` 与 `--json` 由本脚本固定注入，调用方无法绕过（否则 fail 不返回 1）。
#
# 用法（在 pi-runtime pod 内）：
#   bash deploy/eval-regression.sh [--only gen-claim-001] [--timeout 300000] [--interval 5000]
#
# 注入点（供 scripts/verify-eval-regression-gate.sh 离线桩验）：
#   EVAL_NODE_BIN     默认 node
#   EVAL_CLI_JS       默认 cli.js（调用方 cd 到 eval 产物目录）
#   EVAL_REPORT_FILE  默认 /tmp/l1-eval-report.json
#   EVAL_LOG_FILE     默认 /tmp/l1-eval-stderr.log
# ⚠️ 密钥只从进程环境继承，本脚本绝不打印 env、不写凭据到文件。
set -uo pipefail

NODE_BIN="${EVAL_NODE_BIN:-node}"
CLI_JS="${EVAL_CLI_JS:-cli.js}"
REPORT_FILE="${EVAL_REPORT_FILE:-/tmp/l1-eval-report.json}"
LOG_FILE="${EVAL_LOG_FILE:-/tmp/l1-eval-stderr.log}"

# ⚠️ CLI 文件缺失是环境退化（bundle 路径错），绝不能让 node 的 MODULE_NOT_FOUND
#   以 exit 1 误判为「行为退化」卡闸。
if [[ ! -f "$CLI_JS" ]]; then
  echo "::warning::L1 环境退化（missing-cli）：找不到 eval CLI ${CLI_JS}，检查 bundle 路径；勿改提示词。"
  echo "L1_EVAL_VERDICT=DEGRADED (missing-cli)"
  exit 0
fi

# ⚠️ 不能用 set -e：需要捕获 cli.js 的退出码并分流。
"$NODE_BIN" "$CLI_JS" --strict --json "$@" >"$REPORT_FILE" 2>"$LOG_FILE"
rc=$?

case "$rc" in
  0)
    echo "L1_EVAL_VERDICT=PASS (exit 0)"
    echo "L1_EVAL_REPORT=$REPORT_FILE"
    exit 0
    ;;
  1)
    echo "::error::L1 行为回归失败（exit 1）：有 case 判为 fail，属行为退化；请查看报告中的 fail 明细后再决定是否改提示词/工具。"
    echo "L1_EVAL_VERDICT=FAIL (exit 1)"
    echo "L1_EVAL_REPORT=$REPORT_FILE"
    exit 1
    ;;
  2)
    echo "::warning::L1 环境退化（exit 2）：pi-runtime 不可达 / 画布预检失败 / 上游或凭据异常，不判行为退化；先修环境，勿改提示词。"
    echo "L1_EVAL_VERDICT=DEGRADED (exit 2)"
    echo "L1_EVAL_REPORT=$REPORT_FILE"
    exit 0
    ;;
  *)
    echo "::warning::L1 未知退出码 $rc（按环境异常处置，不判行为退化）；检查 node 与 cli.js 是否可用。"
    echo "L1_EVAL_VERDICT=UNKNOWN (exit $rc)"
    echo "L1_EVAL_REPORT=$REPORT_FILE"
    exit 0
    ;;
esac
