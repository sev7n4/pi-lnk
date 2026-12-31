#!/usr/bin/env bash
# 文件：scripts/verify-deploy-status-terminal.sh
# 离线验证部署脚本「失败必须写 status 终态」（deploy/deploy-remote-build.sh）。
#
# 为什么这个脚本进版本库：护栏的唯一价值在「该失败时真的立刻失败」，而它的失败路径
# 只在生产炸一次才知道 ⇒ 必须在 CI 里用桩把路径跑一遍。
#
# 事故背景（2026-12-31 生产 P0，PR #1198 引入的 DI 崩 ⇒ 容器 unhealthy）：
#   部署脚本里 `$COMPOSE up -d ... api` **没有** `|| on_fail`
#   ⇒ compose 返回非 0（"dependency failed to start: container lnkpi-api is unhealthy"）
#   ⇒ 脚本被 set -e 直接打断 ⇒ status 文件永远停在 `running`
#   ⇒ CI 的 "Wait for CVM build" 轮询 180 次直到 job 超时（实测卡满 120 分钟）
#   ⇒ 且**占住 concurrency 组**把后续所有部署堵死、生产 API 全挂近 1 小时。
#
# 场景矩阵：
#   1  容器启动失败（compose up 失败）⇒ status 写 `failed`（不是停在 `running`）
#   2  构建失败（compose build 失败）⇒ status 写 `failed`（既有行为，不能回归）
#   3  健康检查始终失败             ⇒ status 写 `failed`（既有行为，不能回归）
#   4  正常路径                     ⇒ status 最终写 `success`（护栏不能误伤正常部署）
#
# ⛔ 桩的关键：compose 的 build 与 up 都是 `compose -f <file> <sub> ...`，
#    只看 $1 $2 无法区分 ⇒ 必须扫描参数找子命令，否则「容器启动失败」场景会被
#    「构建失败」提前短路，测到的不是要测的路径（第一版判据就踩了这个坑）。
set +e

REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
TARGET="${REPO_ROOT}/deploy/deploy-remote-build.sh"

if [[ ! -f "$TARGET" ]]; then
  echo "FAIL: 找不到被测脚本 ${TARGET}"
  exit 1
fi

PASS=0
FAIL=0
pass() { PASS=$((PASS+1)); echo "PASS: $1"; }
fail() { FAIL=$((FAIL+1)); echo "FAIL: $1"; }

make_stubs() {
  local WORK="$1"

  cat >"${WORK}/docker" <<'EOF'
#!/usr/bin/env bash
if [[ "$1" == "compose" ]]; then
  sub=""
  first=1
  for a in "$@"; do
    if [[ "$first" == "1" ]]; then first=0; continue; fi
    case "$a" in
      build|up) sub="$a"; break ;;
      *) ;;
    esac
  done
  if [[ "$sub" == "build" && "${DOCKER_STUB_MODE}" == "build_fail" ]]; then exit 3; fi
  if [[ "$sub" == "up" && "${DOCKER_STUB_MODE}" == "compose_fail" ]]; then
    echo "dependency failed to start: container lnkpi-api is unhealthy" >&2
    exit 1
  fi
  exit 0
fi
if [[ "$1 $2" == "images --format" ]]; then
  echo "sha256:aaaa  deadbeef"
  echo "sha256:bbbb  latest"
  exit 0
fi
exit 0
EOF
  chmod +x "${WORK}/docker"

  # df 桩：/var/lib/docker 在本机不存在 ⇒ 真 df 返回非 0 ⇒ 脚本 set -e 直接退出，
  # 会掩盖真正要测的路径。桩统一返回低占用率（不触发 builder prune）。
  cat >"${WORK}/df" <<'EOF'
#!/usr/bin/env bash
cat <<'OUT'
Filesystem     1K-blocks    Used Available Use% Mounted on
/dev/disk1s5s1  113000000 8000000  3000000   8% /
OUT
exit 0
EOF
  chmod +x "${WORK}/df"

  cat >"${WORK}/curl" <<'EOF'
#!/usr/bin/env bash
if [[ "${DOCKER_STUB_MODE}" == "health_fail" ]]; then exit 1; fi
echo '{"ok":true}'
exit 0
EOF
  chmod +x "${WORK}/curl"
}

# 跑一个场景；被测脚本会 exit，故用子 shell 执行并回读 status 文件。
run_case() {
  local name="$1" mode="$2" expect_status="$3"
  local WORK; WORK="$(mktemp -d)"
  make_stubs "$WORK"
  (
    export PATH="${WORK}:${PATH}"
    export DOCKER_BIN="${WORK}/docker"
    export CURL_BIN="${WORK}/curl"
    export STATUS_FILE="${WORK}/status"
    export LOG_FILE="${WORK}/log"
    export IMAGE_TAG="deadbeef"
    export VIDEO_TIMELINE_RENDER_ENABLED="false"
    export DOCKER_STUB_MODE="$mode"
    set +e
    # 被测脚本以 exit 结束 ⇒ 不能 source（会终止子 shell 拿不到 rc），
    # 改为写一个 wrapper 执行它并把 rc 落盘。
    cat >"${WORK}/run.sh" <<WRAP
#!/usr/bin/env bash
set +e
# ⛔ 必须在**临时目录**里跑：被测脚本会用相对路径把 .last-good-api-image /
#    .last-api-image 写到 cwd ⇒ 直接在仓库根跑会**污染工作区**，
#    并且这个残留文件会让 deploy/rollback-api-image.sh 的既有判据
#    verify-deploy-rollback.sh 读到过期锚点而误判失败（本轮真实踩到）。
# ⛔ 被测脚本开头有 `cd "$(dirname "$0")/.."` ⇒ 无论从哪调用都会切到
#    「脚本所在目录的上一级」。要真正隔离，必须把脚本**复制**到临时目录的
#    deploy/ 子目录里跑，让它的 cwd 落在临时区内。
mkdir -p "${WORK}/deploy"
cp "${TARGET}" "${WORK}/deploy/deploy-remote-build.sh"
cd "${WORK}"
bash "${WORK}/deploy/deploy-remote-build.sh" >"${WORK}/stdout" 2>"${WORK}/stderr"
echo \$? >"${WORK}/rc"
WRAP
    chmod +x "${WORK}/run.sh"
    "${WORK}/run.sh"
  )
  local rc; rc="$(cat "${WORK}/rc" 2>/dev/null || echo 99)"
  local status; status="$(cat "${WORK}/status" 2>/dev/null || echo MISSING)"

  if [[ "$status" == "$expect_status" ]]; then
    pass "${name}: status=${status}"
  else
    fail "${name}: status=${status}（期望 ${expect_status}）"
    echo "  --- log tail ---"; tail -6 "${WORK}/log" 2>/dev/null | sed 's/^/  /'
  fi
  if [[ "$expect_status" == "success" ]]; then
    if [[ "$rc" == "0" ]]; then pass "${name}: 退出码 0"; else fail "${name}: 退出码=${rc}（期望 0）"; fi
  else
    if [[ "$rc" != "0" ]]; then pass "${name}: 退出码非 0（${rc}）"; else fail "${name}: 退出码=0（期望非 0）"; fi
  fi
  rm -rf "${WORK}"
}

run_case "容器启动失败写终态" compose_fail failed
run_case "构建失败写终态" build_fail failed
run_case "健康检查失败写终态" health_fail failed
run_case "正常路径写 success" ok success

echo ""
echo "PASS=${PASS} FAIL=${FAIL}"
[[ "$FAIL" == "0" ]] || exit 1
exit 0
