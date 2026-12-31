#!/usr/bin/env bash
# 在服务器 /opt/lnkpi 执行：本地 docker build + compose up（无 TCR 跨境 push）
set -euo pipefail

cd "$(dirname "$0")/.."
if [[ -f .env ]]; then
  set -a
  # shellcheck disable=SC1091
  source .env
  set +a
fi
IMAGE_TAG="${IMAGE_TAG:?set IMAGE_TAG to git commit sha}"
STATUS_FILE="${STATUS_FILE:-/tmp/lnkpi-deploy-${IMAGE_TAG}.status}"
LOG_FILE="${LOG_FILE:-/tmp/lnkpi-deploy-${IMAGE_TAG}.log}"
export LNKPI_API_IMAGE="lnkpi-api:${IMAGE_TAG}"
export USE_TENCENT_APT_MIRROR=1
export DOCKER_BUILDKIT=1
export COMPOSE_DOCKER_CLI_BUILD=1

# ⛔ 可注入点（与 deploy/rollback-api-image.sh 同约定）：DOCKER_BIN / CURL_BIN / COMPOSE_FILE。
# 护栏的失败路径只能在生产炸一次才知道 ⇒ 必须能用桩在 CI 里离线跑。
# 2026-12-31 生产 P0：容器启动失败未写 status 终态 ⇒ CI 卡 120 分钟且堵死并发组。
DOCKER_BIN="${DOCKER_BIN:-docker}"
CURL_BIN="${CURL_BIN:-curl}"
COMPOSE_FILE="${COMPOSE_FILE:-deploy/docker-compose.prod.yml}"
COMPOSE="${DOCKER_BIN} compose -f ${COMPOSE_FILE}"

log() {
  echo "[$(date -u +%H:%M:%S)] $*" >>"$LOG_FILE"
}

set_status() {
  echo "$1" > "$STATUS_FILE"
  log "status=$1"
}

on_fail() {
  set_status failed
  "$DOCKER_BIN" logs lnkpi-api --tail 40 2>&1 || true
  exit 1
}

set_status running

log "=== Disk before build (${LNKPI_API_IMAGE}) ==="
df -h / /var/lib/docker 2>/dev/null || df -h /

log "=== Prune unused Docker data ==="
"$DOCKER_BIN" image prune -f >/dev/null 2>&1 || true
# 仅在 Docker 数据盘 >85% 时清理 builder cache，避免误删 apt/pnpm 层缓存导致冷构建 1h+
docker_use_pct=$(df /var/lib/docker 2>/dev/null | awk 'NR==2 {gsub(/%/,"",$5); print $5}')
if [[ -z "${docker_use_pct}" ]]; then
  docker_use_pct=$(df / | awk 'NR==2 {gsub(/%/,"",$5); print $5}')
fi
if [[ "${docker_use_pct:-0}" -gt 85 ]]; then
  log "Docker disk ${docker_use_pct}% — pruning builder cache older than 7d"
  "$DOCKER_BIN" builder prune -f --filter 'until=168h' >/dev/null 2>&1 || true
else
  log "Docker disk ${docker_use_pct}% — keeping builder cache"
fi
# 回滚支持：保留当前 tag、latest，以及最近 KEEP_PREVIOUS 个历史版本（默认 1），其余 tag 清理。
# 依据：lnkpi-api 各层（依赖 562MB / apt 473MB / 基础 243MB）在两次构建间内容稳定，
# Docker 按层内容寻址共享 → 多留一个历史版本的真实磁盘增量 ≈ 业务层（apps/server/dist，约 1MB）。
KEEP_PREVIOUS="${LNKPI_KEEP_PREVIOUS:-1}"
protect_ids="$(
  "$DOCKER_BIN" images --format '{{.ID}}' --filter "reference=lnkpi-api:${IMAGE_TAG}" 2>/dev/null || true
  "$DOCKER_BIN" images --format '{{.ID}}' --filter 'reference=lnkpi-api:latest' 2>/dev/null || true
)"
prev_ids="$(
  "$DOCKER_BIN" images --format '{{.ID}} {{.CreatedAt}}' lnkpi-api 2>/dev/null \
    | sort -k2,3 -r \
    | awk '{print $1}' \
    | uniq \
    | grep -vxF -f <(printf '%s\n' "$protect_ids" | sed '/^[[:space:]]*$/d') \
    | head -n "$KEEP_PREVIOUS" || true
)"
keep_ids="$(printf '%s\n%s\n' "$protect_ids" "$prev_ids" | sed '/^[[:space:]]*$/d' | sort -u)"
prev_tag=""
if [[ -n "${prev_ids//[[:space:]]/}" ]]; then
  prev_tag="$("$DOCKER_BIN" images --format '{{.ID}} {{.Tag}}' lnkpi-api 2>/dev/null \
    | awk -v id="$(printf '%s\n' "$prev_ids" | head -n1)" '$1==id && $2!="latest" && $2!="<none>" {print $2; exit}')"
  if [[ -n "$prev_tag" ]]; then
    printf '%s\n' "$prev_tag" > .last-api-image 2>/dev/null || true
    log "rollback point kept: lnkpi-api:${prev_tag}"
    log "rollback cmd: LNKPI_API_IMAGE=lnkpi-api:${prev_tag} docker compose -f deploy/docker-compose.prod.yml up -d --no-build --force-recreate api"
  fi
else
  log "no previous lnkpi-api image to keep (first deploy or already pruned)"
fi
log "=== Prune old lnkpi-api images (keep ${LNKPI_API_IMAGE}, latest${prev_tag:+, lnkpi-api:${prev_tag}}) ==="
"$DOCKER_BIN" images --format '{{.ID}} {{.Tag}}' lnkpi-api 2>/dev/null | while read -r id tag; do
  [[ -z "${tag:-}" || "$tag" == "<none>" ]] && continue
  printf '%s\n' "$keep_ids" | grep -qx "$id" && continue
  log "pruning lnkpi-api:${tag}"
  "$DOCKER_BIN" rmi "lnkpi-api:${tag}" 2>/dev/null || true
done

log "=== Building ${LNKPI_API_IMAGE} on CVM ==="
if ! $COMPOSE build --progress=plain api >>"$LOG_FILE" 2>&1; then
  on_fail
fi
"$DOCKER_BIN" tag "${LNKPI_API_IMAGE}" lnkpi-api:latest

log "=== Starting container ==="
# 只起 api：pi-runtime 由 K3s 独立部署（见 docs/ops/RUNBOOK-pi-runtime-deploy.md），不在本 compose 内
# ⛔ 必须 `|| on_fail`：容器起不来时 compose 返回非 0（"dependency failed to start:
# container lnkpi-api is unhealthy"）。此前本行**没有** `|| on_fail` ⇒ 脚本被 set -e
# 直接打断 ⇒ status 文件永远停在 `running` ⇒ CI 的 "Wait for CVM build" 轮询 180 次
# 直到 job 超时（实测卡满 120 分钟），且**占住 concurrency 组**把后续部署全部堵死。
# 2026-12-31 生产 P0 实证（VoiceProfilesController DI 崩 ⇒ 容器 unhealthy）。
if ! $COMPOSE up -d --no-build --force-recreate --remove-orphans api; then
  on_fail
fi

# ⚠️⚠️ 视频时间线渲染 worker 必须在**同一次部署**里一起重建。
# 以前这里只 up api ⇒ worker 永远停在旧镜像：2026-12-12 实测落后 **2 周**
# （独占 1.8GB 磁盘，且跑的是不含 A4b/A1 的旧代码 ⇒ 渲染行为与主干脱节）。
# worker 与 api 共用 ${LNKPI_API_IMAGE} ⇒ 版本必然一致，不可能再漂移。
# ⚠️ `video-timeline-worker` 在 compose 里带 `profiles: ["video-timeline"]`
#    ⇒ 必须显式 `--profile video-timeline` 才会被纳入。
# ⚠️ 开关关闭时**不起**（profile 默认不启动），保持既有语义。
if [[ "${VIDEO_TIMELINE_RENDER_ENABLED:-false}" == "true" ]]; then
  log "=== Starting video-timeline worker (${LNKPI_API_IMAGE}) ==="
  # ⛔ 同上：worker 依赖 api 健康；api 起不来时这里也会非 0 退出 ⇒ 必须写终态。
  if ! $COMPOSE --profile video-timeline up -d --no-build --force-recreate video-timeline-worker; then
    on_fail
  fi
else
  log "VIDEO_TIMELINE_RENDER_ENABLED != true ⇒ 跳过 video-timeline-worker（profile 默认不启动）"
fi

log "=== Port binding ==="
ss -tlnp | grep ':5100' || true
"$DOCKER_BIN" port lnkpi-api 2>/dev/null || true

if command -v ufw >/dev/null 2>&1 && sudo ufw status 2>/dev/null | grep -qi active; then
  log "=== UFW active, allowing TCP 5100 ==="
  sudo ufw allow 5100/tcp comment 'lnkpi-api' || true
  sudo ufw status numbered | grep 5100 || true
fi

log "=== Waiting for health ==="
for i in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15; do
  if "$CURL_BIN" -fsS "http://127.0.0.1:5100/api/health" >/dev/null 2>&1; then
    "$CURL_BIN" -fsS "http://127.0.0.1:5100/api/health" | head -c 200
    echo ""
    log "=== Sync platform channel baseUrl from container env ==="
    "$DOCKER_BIN" exec lnkpi-api node -e "
const { PrismaClient } = require('@prisma/client');
const url = (process.env.OPENAI_BASE_URL || '').trim();
if (!url) { console.log('skip platform baseUrl sync: OPENAI_BASE_URL unset'); process.exit(0); }
const p = new PrismaClient();
p.providerChannel.update({ where: { id: 'platform' }, data: { baseUrl: url } })
  .then((row) => { console.log('platform.baseUrl synced to', row.baseUrl); return p.\$disconnect(); })
  .catch((err) => { console.error(err); process.exit(1); });
" >>"$LOG_FILE" 2>&1 || log "WARN: platform baseUrl sync failed (non-fatal)"

    # 服务齐全性门禁（2026-10-15 抠图 502 事故：本脚本此前只 up api，永远发现不了 matting/segment 缺失）。
    # reconcile 顺手补齐缺失服务；verify 结果进部署日志，失败不阻断（guard cron 每分钟继续 reconcile）。
    if [ -x /usr/local/sbin/lnkpi-service-guard.sh ]; then
      /usr/local/sbin/lnkpi-service-guard.sh >>"$LOG_FILE" 2>&1 || log "WARN: service-guard reconcile 报错（非致命）"
      if /usr/local/sbin/lnkpi-service-guard.sh --verify >>"$LOG_FILE" 2>&1; then
        log "service-guard --verify: api/matting/segment 全部在位"
      else
        log "WARN: service-guard --verify 未通过（详情 ${LOG_FILE}），cron 将继续 reconcile"
      fi
    else
      log "WARN: /usr/local/sbin/lnkpi-service-guard.sh 未安装，跳过服务齐全性门禁（见 docs/ops/RUNBOOK-service-guard.md）"
    fi

    # 记录「上次成功部署的镜像」：回滚锚点必须锚在真正跑通健康检查的版本上，
    # 而不是「按时间最近的镜像」——后者可能是上一次失败部署留下的坏镜像
    # （2026-11-16 事故实证：坏镜像 bd038ea9 比好镜像 de30e8f8 更新）。
    printf '%s\n' "$IMAGE_TAG" > .last-good-api-image 2>/dev/null || true
    log "last-good 镜像已记录: lnkpi-api:${IMAGE_TAG}"

    set_status success
    log "部署完成 (IMAGE=${LNKPI_API_IMAGE})"
    exit 0
  fi
  log "health attempt $i failed, retry..."
  sleep $((i <= 5 ? 5 : 10))
done

log "health check failed after retries"

# ── 自动回滚护栏（2026-11-16 事故 #929 引入）────────────────────────────────
# 新镜像起不来时，容器会停在崩溃回环（/api/health 502 长时间无人值守）。
# 此前这里直接 on_fail 退出，而「回滚命令」只打印在日志里没人执行 ⇒ 必须人工介入。
# 现在自动回滚到构建前捕获的 prev_tag（见上方 rollback point 捕获逻辑），并留 marker 供 CI 展示。
ROLLBACK_MARKER="${STATUS_FILE}.rollback"
PREV_TAG="${prev_tag:-}" IMAGE_TAG="$IMAGE_TAG" \
  API_HEALTH_URL="http://127.0.0.1:5100/api/health" \
  COMPOSE_FILE="deploy/docker-compose.prod.yml" \
  LOG_FILE="$LOG_FILE" MARKER_FILE="$ROLLBACK_MARKER" \
  LAST_GOOD_FILE=".last-good-api-image" \
  bash deploy/rollback-api-image.sh || true

if [[ -f "$ROLLBACK_MARKER" ]]; then
  log "!!! 已自动回滚到 lnkpi-api:${prev_tag}（服务已恢复，但本次部署仍判失败）"
else
  log "!!! 自动回滚未成功，需人工介入（marker: ${ROLLBACK_MARKER}）"
fi
set_status failed
"$DOCKER_BIN" logs lnkpi-api --tail 40 2>&1 || true
exit 1
