#!/usr/bin/env bash
# 在服务器 /opt/lnkpi 执行：从 TCR 拉取镜像并启动
set -euo pipefail

cd "$(dirname "$0")/.."
# ⚠️ 与 deploy-remote-build.sh 同口径：worker 的启停开关在 .env 里。
#    放在变量校验**之前** source ⇒ .env 不会覆盖脚本要求的 IMAGE_TAG/TCR_*（.env 里也没有这些键）。
if [[ -f .env ]]; then
  set -a
  # shellcheck disable=SC1091
  source .env
  set +a
fi
IMAGE_TAG="${IMAGE_TAG:?set IMAGE_TAG to git commit sha}"
TCR_REGISTRY="${TCR_REGISTRY:?set TCR_REGISTRY e.g. ccr.ccs.tencentyun.com}"
TCR_NAMESPACE="${TCR_NAMESPACE:?set TCR_NAMESPACE e.g. lnkpi}"
IMAGE_REPO="${TCR_REGISTRY}/${TCR_NAMESPACE}/lnkpi-api"
# ⚠️ worker 与 api 必须用**同一个镜像**（compose 里 worker 的 image 取 ${LNKPI_API_IMAGE}）
#    ⇒ 否则 worker 会退回默认的 `lnkpi-api:local`（不存在）而启动失败。
export LNKPI_API_IMAGE="${IMAGE_REPO}:${IMAGE_TAG}"

COMPOSE="docker compose -f deploy/docker-compose.prod.yml -f deploy/docker-compose.prod.images.yml"

echo "=== Disk before pull (${IMAGE_REPO}) ==="
df -h / /var/lib/docker 2>/dev/null || df -h /

set +euo
docker image prune -f >/dev/null 2>&1
docker images "$IMAGE_REPO" --format '{{.Tag}}' 2>/dev/null | while read -r tag; do
  [[ -z "$tag" || "$tag" == "<none>" ]] && continue
  [[ "$tag" == "$IMAGE_TAG" || "$tag" == "latest" ]] && continue
  docker rmi "${IMAGE_REPO}:${tag}" 2>/dev/null || true
done
set -euo pipefail

for i in 1 2 3 4 5; do
  if TCR_REGISTRY="$TCR_REGISTRY" TCR_NAMESPACE="$TCR_NAMESPACE" IMAGE_TAG="$IMAGE_TAG" $COMPOSE pull api; then
    break
  fi
  [[ "$i" -eq 5 ]] && { echo "pull failed"; exit 1; }
  sleep $((i * 20))
done

# 只起 api；agent-runtime 不走 TCR 自动部署
TCR_REGISTRY="$TCR_REGISTRY" TCR_NAMESPACE="$TCR_NAMESPACE" IMAGE_TAG="$IMAGE_TAG" $COMPOSE up -d --no-build api

# ⚠️⚠️ 视频时间线渲染 worker 必须与 api **同一次部署**里一起重建。
# 以前这里只 up api ⇒ worker 永远停在旧镜像（2026-12-12 实测落后 2 周、
# 独占 1.8GB 磁盘，且跑的是不含 A4b/A1 的旧代码）。
# 与 deploy-remote-build.sh / cvm-recover.sh 同一口径：共用 ${LNKPI_API_IMAGE} + profile 显式启用。
if [[ "${VIDEO_TIMELINE_RENDER_ENABLED:-false}" == "true" ]]; then
  echo "=== Starting video-timeline worker (${LNKPI_API_IMAGE}) ==="
  TCR_REGISTRY="$TCR_REGISTRY" TCR_NAMESPACE="$TCR_NAMESPACE" IMAGE_TAG="$IMAGE_TAG" \
    $COMPOSE --profile video-timeline up -d --no-build --force-recreate video-timeline-worker
else
  echo "VIDEO_TIMELINE_RENDER_ENABLED != true ⇒ 跳过 video-timeline-worker（profile 默认不启动）"
fi

echo "等待健康检查..."
for i in 1 2 3 4 5 6 7 8 9 10; do
  if curl -fsS "http://127.0.0.1:5100/api/health" >/dev/null 2>&1; then
    curl -fsS "http://127.0.0.1:5100/api/health" | head -c 200
    echo ""
    echo "部署完成 (IMAGE_TAG=$IMAGE_TAG, registry=${IMAGE_REPO})"
    # 服务齐全性门禁（2026-10-15 抠图 502 事故：本脚本此前只 up api，永远发现不了 matting/segment 缺失）。
    # guard 缺失 ⇒ 只打 WARN 不阻断；reconcile 顺手补齐缺失服务；verify 结果进部署日志。
    # ⚠️ 故意不因 verify 失败而 exit 1：部署主目标是 api 新版本，guard cron 每分钟还会继续 reconcile。
    if [ -x /usr/local/sbin/lnkpi-service-guard.sh ]; then
      /usr/local/sbin/lnkpi-service-guard.sh || true
      if /usr/local/sbin/lnkpi-service-guard.sh --verify; then
        echo "service-guard --verify: api/matting/segment 全部在位"
      else
        echo "WARN: service-guard --verify 未通过（详情 /var/log/lnkpi-service-guard.log），cron 将继续 reconcile"
      fi
    else
      echo "WARN: /usr/local/sbin/lnkpi-service-guard.sh 未安装，跳过服务齐全性门禁（见 docs/ops/RUNBOOK-service-guard.md）"
    fi
    exit 0
  fi
  echo "health attempt $i failed, retry..."
  sleep $((i <= 3 ? 5 : 10))
done
echo "health check failed after retries"
docker logs lnkpi-api --tail 30 2>&1 || true
exit 1
