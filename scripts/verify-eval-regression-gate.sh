#!/usr/bin/env bash
# 离线验证 L1 回归门禁的退出码分流（deploy/eval-regression.sh）。
#
# 为什么进 CI：分流逻辑的唯一价值在「该失败时真卡、该放行时真放行」，而它的
# 0/1/2 三条路径只能在真实模型跑批时才会自然出现 ⇒ 用桩把每条路径跑一遍。
# 与 scripts/verify-deploy-rollback.sh 同族：行为级断言，不是文本匹配。
#
# 场景矩阵（对应 spec 2026-12-23-eval-regression-gate-design.md §4.1）：
#   S1  exit 0 ⇒ 脚本 exit 0，PASS，无 ::error:: / ::warning::
#   S2  exit 1 ⇒ 脚本 exit 1，::error::，无 ::warning::
#   S3  exit 2 ⇒ 脚本 exit 0，::warning::，无 ::error::
#   S4  透传参数 ⇒ 桩收到 --strict --json 及 only/timeout/interval
#   S5  凭据不落盘 ⇒ BYOK sentinel 不出现在脚本 stdout / report / log
#   S6  流水线静态面 ⇒ 无 push/schedule，AGENTS.md 已声明，调用链完整
#   S7  编译产物契约 ⇒ 两次 tsc 均带 --types node / --typeRoots，且排除 *.test.ts
#   S8  pod 内路径链 ⇒ EVAL_CLI_JS 指向 $RUN_DIR/eval/cli.js，CLI 缺失按环境退化告警不卡闸
#   S9  ESM 相对 import 扩展名 ⇒ 生产 loader 相对 import 必须带 .js（否则 ESM bundle 报 ERR_MODULE_NOT_FOUND）
#   S10 BYOK 全路径透传 ⇒ 单轮与多轮 runEvalCase 调用均透传 llmOverride（否则多轮回落 AGNES 429）
set +e

REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
TARGET="${REPO_ROOT}/deploy/eval-regression.sh"
WORKFLOW="${REPO_ROOT}/.github/workflows/eval-regression.yml"
AGENTS="${REPO_ROOT}/AGENTS.md"

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT INT TERM

PASS=0
FAIL=0
pass() { PASS=$((PASS + 1)); echo "PASS: $*"; }
fail() { FAIL=$((FAIL + 1)); echo "FAIL: $*"; }

[[ -f "$TARGET" ]] || { echo "FAIL: 找不到被测脚本 $TARGET"; exit 1; }
[[ -f "$WORKFLOW" ]] || { echo "FAIL: 找不到 $WORKFLOW"; exit 1; }

# ── 桩：替代 node，仅按 STUB_EXIT 返回，并记录 argv ───────────────────────
cat >"$WORK/node-stub" <<'STUB'
#!/usr/bin/env bash
printf '%s\n' "$*" > "$STUB_ARGS_FILE"
echo "stub stdout: verdict report"
echo "stub stderr: diagnostic" >&2
exit "${STUB_EXIT:-0}"
STUB
chmod +x "$WORK/node-stub"
: >"$WORK/cli.js" # 桩 CLI 文件（供 missing-cli 守卫通过）

SENTINEL="EVAL_BYOK_SENTINEL_DO_NOT_LEAK"
run_case() {
  local stub_exit="$1" name="$2"
  local args_file="${WORK}/${name}.args"
  local report="${WORK}/${name}.json"
  local log="${WORK}/${name}.log"
  local out="${WORK}/${name}.out"

  STUB_EXIT="$stub_exit" STUB_ARGS_FILE="$args_file" \
  EVAL_NODE_BIN="$WORK/node-stub" EVAL_CLI_JS="$WORK/cli.js" \
  EVAL_REPORT_FILE="$report" EVAL_LOG_FILE="$log" \
  EVAL_BYOK_API_KEY="$SENTINEL" \
    bash "$TARGET" --only gen-claim-001 --timeout 300000 --interval 5000 >"$out" 2>&1
  echo $? >"${WORK}/${name}.rc"
}

# S1
run_case 0 s1
rc=$(cat "$WORK/s1.rc")
out=$(cat "$WORK/s1.out")
[[ "$rc" == "0" ]] && grep -q "L1_EVAL_VERDICT=PASS" <<<"$out" \
  && ! grep -q "::error::\|::warning::" <<<"$out" \
  && pass "S1 exit 0 ⇒ PASS 且无误报标记" || fail "S1 exit 0 分流错误（rc=$rc）"

# S2
run_case 1 s2
rc=$(cat "$WORK/s2.rc")
out=$(cat "$WORK/s2.out")
[[ "$rc" == "1" ]] && grep -q "::error::" <<<"$out" && ! grep -q "::warning::" <<<"$out" \
  && pass "S2 exit 1 ⇒ 行为退化卡闸" || fail "S2 exit 1 分流错误（rc=$rc）"

# S3
run_case 2 s3
rc=$(cat "$WORK/s3.rc")
out=$(cat "$WORK/s3.out")
[[ "$rc" == "0" ]] && grep -q "::warning::" <<<"$out" && ! grep -q "::error::" <<<"$out" \
  && pass "S3 exit 2 ⇒ 环境告警不卡闸" || fail "S3 exit 2 分流错误（rc=$rc）"

# S4
args=$(cat "$WORK/s1.args")
[[ "$args" == *"--strict --json"* && "$args" == *"--only gen-claim-001"* \
  && "$args" == *"--timeout 300000"* && "$args" == *"--interval 5000"* ]] \
  && pass "S4 固定注入 --strict --json 并透传参数" || fail "S4 参数透传错误（args=$args）"

# S5
if grep -q "$SENTINEL" "$WORK/s1.out" "$WORK/s1.json" "$WORK/s1.log" "$TARGET" \
   "${REPO_ROOT}/deploy/eval-run-in-pod.sh"; then
  fail "S5 BYOK sentinel 泄漏到了输出或脚本"
else
  pass "S5 凭据不落盘、不回显"
fi

# S6：静态面（触发面 + 调用链 + AGENTS.md 声明）
on_ok=1
awk '/^on:/{flag=1;next} /^[a-z_]+:/{flag=0} flag && /schedule:|push:/{found=1} END{exit found?1:0}' "$WORKFLOW" || on_ok=0
[[ "$on_ok" == "1" ]] && grep -q "workflow_dispatch" "$WORKFLOW" \
  && pass "S6a 仅 workflow_dispatch，无 push/schedule" || fail "S6a 触发面不合契约"

grep -q "eval-regression.sh" "$WORKFLOW" && grep -q "eval-run-in-pod.sh" "$WORKFLOW" \
  && pass "S6b 流水线调用链完整" || fail "S6b 流水线未调用分流脚本"

grep -q "eval-regression.yml" "$AGENTS" \
  && pass "S6c AGENTS.md 已声明该 workflow" || fail "S6c AGENTS.md 未声明 eval-regression.yml"

# S7：编译脚本离线契约（2026-12-23 首次真实 dispatch 的 CI-only 编译失败）
COMPILE="${REPO_ROOT}/deploy/compile-eval-bundle.sh"
if [[ ! -f "$COMPILE" ]]; then
  fail "S7 找不到 deploy/compile-eval-bundle.sh"
else
  cat >"$WORK/tsc-stub" <<'STUB'
#!/usr/bin/env bash
printf '%s\n' "$*" >> "$STUB_COMPILE_ARGS"
STUB
  chmod +x "$WORK/tsc-stub"
  : >"$WORK/compile.args"
  STUB_COMPILE_ARGS="$WORK/compile.args" \
    TSC="$WORK/tsc-stub" bash "$COMPILE" "$WORK/bundle" >"$WORK/compile.out" 2>&1
  compile_rc=$?
  args_file="$WORK/compile.args"
  lines=$(wc -l <"$args_file" 2>/dev/null || echo 0)
  bad_types=$(grep -c -v -- '--types node' "$args_file" 2>/dev/null || true)
  bad_roots=$(grep -c -v -- '--typeRoots services/pi-runtime/node_modules/@types' "$args_file" 2>/dev/null || true)
  test_files=$(grep -c '\.test\.ts' "$args_file" 2>/dev/null || true)
  [[ "$compile_rc" == "0" && "$lines" == "2" && "$bad_types" == "0" && "$bad_roots" == "0" && "$test_files" == "0" ]] \
    && pass "S7a 两次 tsc 均显式带 node 类型根且排除 *.test.ts" \
    || fail "S7a 编译参数不合契约（rc=$compile_rc lines=$lines bad_types=$bad_types bad_roots=$bad_roots test_files=$test_files）"

  if [[ -f "$WORK/bundle/package.json" ]] && grep -q '"type":"module"' "$WORK/bundle/package.json" \
     && [[ -f "$WORK/bundle/prompt-registry/MANIFEST.yaml" ]] \
     && [[ -f "$WORK/bundle/deploy/eval-regression.sh" && -f "$WORK/bundle/deploy/eval-run-in-pod.sh" ]] \
     && grep -q "compile-eval-bundle.sh" "$WORKFLOW" \
     && ! grep -q '"\$TSC"' "$WORKFLOW"; then
    pass "S7b bundle 契约完整且 workflow 调用下沉脚本"
  else
    fail "S7b bundle 契约或 workflow 调用链不完整"
  fi
fi

# S8：pod 内路径链与 missing-cli 守卫（2026-12-23 第三次真实 dispatch 实证）
POD_SH="${REPO_ROOT}/deploy/eval-run-in-pod.sh"
if [[ -f "$POD_SH" ]] && grep -q 'EVAL_CLI_JS="\$RUN_DIR/eval/cli.js"' "$POD_SH" \
   && grep -q -- '--rootDir services/pi-runtime/src' "$COMPILE"; then
  pass "S8a pod CLI 路径契约与 bundle eval/cli.js 布局一致"
else
  fail "S8a pod CLI 路径契约未指向 \$RUN_DIR/eval/cli.js"
fi

missing_out="${WORK}/missing-cli.out"
EVAL_NODE_BIN="$WORK/node-stub" EVAL_CLI_JS="${WORK}/nonexistent-cli.js" \
  bash "$TARGET" >"$missing_out" 2>&1
missing_rc=$?
[[ "$missing_rc" == "0" ]] && grep -q "::warning::" "$missing_out" \
  && ! grep -q "::error::" "$missing_out" \
  && pass "S8b CLI 缺失按环境退化告警，不误判行为退化" \
  || fail "S8b CLI 缺失分流错误（rc=$missing_rc）"

# S9：生产 loader 的 ESM 相对 import 必须带 .js 扩展名
LOADER="${REPO_ROOT}/apps/server/src/agent/pi-runtime/prompt-registry.loader.ts"
if [[ -f "$LOADER" ]]; then
  bad_imports=$(grep -oE 'from "\./[^"]+"' "$LOADER" | sed 's/from "//;s/"$//' | grep -v '\.js$' || true)
  rel_count=$(grep -c 'from "\./' "$LOADER" || true)
  [[ "$rel_count" -gt 0 && -z "$bad_imports" ]] \
    && pass "S9 生产 loader 相对 import 均带 .js（ESM bundle 可解析）" \
    || fail "S9 生产 loader 存在无 .js 扩展名的相对 import（$bad_imports）"
else
  fail "S9 找不到生产 loader $LOADER"
fi

# S10：单轮与多轮两条 runEvalCase 路径均透传 BYOK 覆盖
RUNNER="${REPO_ROOT}/services/pi-runtime/src/eval/runner.ts"
if [[ -f "$RUNNER" ]]; then
  calls=$(grep -c 'await runEvalCase(' "$RUNNER" || true)
  passthrough=$(grep -c 'llmOverride: options.llmOverride' "$RUNNER" || true)
  [[ "$calls" -ge 2 && "$passthrough" -ge "$calls" ]] \
    && pass "S10 单轮与多轮路径均透传 BYOK llmOverride" \
    || fail "S10 BYOK 透传缺失（calls=$calls passthrough=$passthrough）"
else
  fail "S10 找不到 runner $RUNNER"
fi

# S11：Step Summary 必须展示分流真判定，不得以 job.status 冒充结果
# 直接抽取 workflow 里 Publish 步骤的 summary 生成片段真跑两遍（PASS / DEGRADED），
# 而不是只做文本匹配 —— 否则把「判定」改回「结果：${{ job.status }}」会假绿。
SUMMARY_SNIPPET="${WORK}/publish-snippet.sh"
{
  echo 'set -uo pipefail'
  awk '/set -uo pipefail/{flag=1;next} flag && /\} >> "\$GITHUB_STEP_SUMMARY"/{print;exit} flag{print}' "$WORKFLOW" \
    | sed 's/\${{ job.status }}/success/g'
} > "$SUMMARY_SNIPPET"
printf 'L1_EVAL_VERDICT=DEGRADED (exit 2)\n' > "$WORK/l1-gate.log"
GITHUB_STEP_SUMMARY="$WORK/summary-degraded.md" RUNNER_TEMP="$WORK" RUN_ID="999" \
  bash "$SUMMARY_SNIPPET" >/dev/null 2>&1
if grep -q "判定：DEGRADED (exit 2)" "$WORK/summary-degraded.md" \
  && ! grep -q "结果：success" "$WORK/summary-degraded.md" \
  && grep -q "流水线状态：success" "$WORK/summary-degraded.md"; then
  pass "S11a exit 2 环境退化在 Step Summary 显式标 DEGRADED，不以 success 冒充通过"
else
  fail "S11a Step Summary 把环境退化误报为通过（$(cat "$WORK/summary-degraded.md" 2>/dev/null | tr '\n' ' ')）"
fi
printf 'L1_EVAL_VERDICT=PASS (exit 0)\n' > "$WORK/l1-gate.log"
GITHUB_STEP_SUMMARY="$WORK/summary-pass.md" RUNNER_TEMP="$WORK" RUN_ID="999" \
  bash "$SUMMARY_SNIPPET" >/dev/null 2>&1
grep -q "判定：PASS (exit 0)" "$WORK/summary-pass.md" \
  && pass "S11b exit 0 在 Step Summary 显式标 PASS" \
  || fail "S11b Step Summary 未展示 PASS 判定"
grep -q 'tee "\$RUNNER_TEMP/l1-gate.log"' "$WORKFLOW" \
  && pass "S11c 门禁输出被捕获供 Step Summary 取真判定" \
  || fail "S11c 门禁输出未捕获到 l1-gate.log"

echo "----"
echo "verify-eval-regression-gate: $PASS passed, $FAIL failed"
[[ "$FAIL" -eq 0 ]]
