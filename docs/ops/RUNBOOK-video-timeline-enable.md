# Runbook：视频编辑时间线渲染能力启用（CVM 扩容后）

> 适用对象：CVM 已扩容到 **≥8G 可用内存**并完成磁盘清理后，才可执行本 runbook。
> 背景：渲染 worker 是 editly + FFmpeg 的原生进程，实测单任务峰值内存显著；当前 CVM
> 3.6Gi 总内存、可用不足 500Mi 时**禁止启用**，否则 OOM 会连带打挂 api。
> spec：`docs/superpowers/specs/2026-11-25-video-timeline-editor-design.md` §6.4；
> 取证：`deploy/video-timeline/SPIKE_RESULT.md`（editly 0.14.2 + FFmpeg 5.1.9，7s/1280×720 h264+aac PASS）。

## 前置检查（不满足则停止）

```bash
ssh deploy-cvm 'free -h | head -2; df -h / | tail -1; swapon --show | head -3'
```

判据：可用内存 ≥ 4G（推荐 8G 总内存、可用 ≥ 5G），根分区余量 ≥ 6G。不满足者先扩容/清理，
不要往下走。`--profile video-timeline` 的 worker 设了 `mem_limit: 2g`，但宿主内存不足时
仍会触发整机 OOM killer。

## 两个开关必须同步（缺一即"假上线"）

| 开关 | 作用域 | 生效方式 | 默认值 |
| --- | --- | --- | --- |
| `VIDEO_TIMELINE_RENDER_ENABLED` | 后端（api render 端点 + 下发给前端的运行时能力位） | CVM `/opt/lnkpi/.env` + api 容器 recreate | `false` |
| `video-timeline` compose profile | worker 进程 | `docker compose --profile video-timeline up -d` | 不启 |

> ⭐ **2026-12-09 起前端不再是独立开关**：导出按钮改为读取服务端运行时能力位
> `GET /api/agent/capabilities/list` → `data.videoTimelineRenderEnabled`。
> 后端开关变化后**无需重建 web**，刷新页面即可生效。
> 口径单点收敛在 `packages/shared/src/videoTimelineRenderCapability.ts`
> （`isVideoTimelineRenderEnabled()`，只认字面量 `'true'`），
> 服务端 render 受理与前端按钮判定共用同一事实源。

两者不一致的假失败：**后端开、worker 关** → 按钮可点但 render 作业失败（由 GenerationRecord
状态如实呈现，**不会**伪装成按钮问题）；**worker 开、后端关** → 后端拒绝受理（503）。

⚠️ 按钮启用只表示「后端允许提交渲染作业」，**不代表 worker 一定健康** ——
worker 挂掉时由 GenerationRecord 状态呈现失败，不要用按钮状态代替健康探测。

## 步骤

### 1. 打开后端开关（运行时，无需重建镜像）

```bash
ssh deploy-cvm 'cd /opt/lnkpi && \
  grep -q "^VIDEO_TIMELINE_RENDER_ENABLED=" .env \
    && sed -i "s/^VIDEO_TIMELINE_RENDER_ENABLED=.*/VIDEO_TIMELINE_RENDER_ENABLED=true/" .env \
    || echo "VIDEO_TIMELINE_RENDER_ENABLED=true" >> .env; \
  grep VIDEO_TIMELINE_RENDER_ENABLED .env'
```

api 容器的 `env_file: ../.env` 只在容器**创建时**读取；改完 `.env` 必须 recreate 才生效：

```bash
ssh deploy-cvm 'cd /opt/lnkpi && \
  IMG=$(docker inspect -f "{{.Config.Image}}" lnkpi-api) && \
  echo "recreating api with $IMG" && \
  LNKPI_API_IMAGE="$IMG" docker compose -f deploy/docker-compose.prod.yml up -d --no-build --force-recreate api'
```

> ⚠️ 必须显式传当前镜像名：compose 的 `image: ${LNKPI_API_IMAGE:-lnkpi-api:local}` 在不传时
> 会回退到 `lnkpi-api:local`，而生产实际跑的是带 SHA tag 的镜像——不传等于悄悄降级。

判据：api 容器内 `node -e "console.log(process.env.VIDEO_TIMELINE_RENDER_ENABLED)"` 输出 `true`；
或完整判据走第 4 步取证脚本（render 不再返回 503），不必手动构造请求。

### 2. 启动渲染 worker（profile 默认不启）

```bash
ssh deploy-cvm 'cd /opt/lnkpi && \
  IMG=$(docker inspect -f "{{.Config.Image}}" lnkpi-api) && \
  LNKPI_API_IMAGE="$IMG" docker compose -f deploy/docker-compose.prod.yml --profile video-timeline up -d --no-build video-timeline-worker && \
  docker ps --format "{{.Names}} {{.Status}}" --filter name=lnkpi-vt-worker'
```

worker 复用 api 镜像（内含 `/opt/editly` + NODE_PATH），entrypoint 覆盖为
`xvfb-run -a node dist/video-timeline.worker.js`，并发 1、`mem_limit: 2g`、依赖 api healthy。
判据：容器 Up 且日志无 `NODE_PATH`/`editly` 解析错误
（`docker logs --tail 30 lnkpi-vt-worker`）。

### 3. 验证前端按钮已跟随运行时能力（**无需重建 web**）

前端导出按钮直接读服务端能力端点，因此**不需要**任何 web 构建/发布动作。
后端 recreate 完成后刷新页面即可：

```bash
# 3a. 确认能力端点已下发 true（免鉴权）
curl -s http://119.29.173.89:8888/api/agent/capabilities/list \
  | python3 -c 'import sys,json;d=json.load(sys.stdin).get("data") or {};print("videoTimelineRenderEnabled =",d.get("videoTimelineRenderEnabled"))'
```

判据：输出 `videoTimelineRenderEnabled = True`。

### 3b. 浏览器侧确认（打开含时间线草稿节点的画布）

导出按钮的 `title` 应为 `渲染成片` 且**非** `disabled`。禁用态的 `title` 会区分三种原因：

| `title` | 含义 |
| --- | --- |
| `渲染成片` | 能力已确认可用 |
| `正在确认渲染能力` | 能力仍在加载中（瞬态，稍等即可） |
| `服务端渲染未启用` | 后端开关为 false |
| `无法确认服务端渲染能力，请刷新重试` | 能力端点不可用或字段缺失（fail-closed） |

⚠️ 页面须**刷新**才会重新拉取能力（`useCapabilities()` 有模块级 `loaded` 标志，
不做热更新）——这是刻意取舍：能力端点只应请求一次。

### 4. 启用态生产取证

⚠️ 启用态 worker 会**真实下载素材并做归属校验**（`resolveDownloadSource`：
`/api/uploads/<userId>/<file>` 中的 userId 必须等于登录用户，文件必须存在）。
脚本默认的 `/api/uploads/demo/seed.mp4` 是占位路径（404），禁用态不下载所以无所谓，
启用态必须先上传一个属于取证账号的真实素材，并用 `VT_SEED_URL` 注入：

```bash
# 4a. 在 CVM 生成一个 2s 小 mp4 并以取证账号上传，拿到返回 data.url
ssh deploy-cvm 'docker exec lnkpi-api ffmpeg -y -f lavfi -i color=c=blue:s=320x180:d=2:r=25 \
  -c:v libx264 -pix_fmt yuv420p /tmp/vt-seed.mp4 >/dev/null 2>&1 && \
  docker cp lnkpi-api:/tmp/vt-seed.mp4 /tmp/vt-seed.mp4'
TOKEN=$(curl -s -X POST http://119.29.173.89:8888/api/auth/login \
  -H 'Content-Type: application/json' -d '{"phone":"17279698608","code":"123456"}' \
  | python3 -c 'import sys,json;print((json.load(sys.stdin).get("data") or {}).get("token",""))')
SEED_URL=$(curl -s -X POST http://119.29.173.89:8888/api/upload \
  -H "Authorization: Bearer $TOKEN" -F 'file=@/tmp/vt-seed.mp4;type=video/mp4' \
  | python3 -c 'import sys,json;print((json.load(sys.stdin).get("data") or {}).get("url",""))')
echo "SEED_URL=$SEED_URL"

# 4b. 注入素材 URL 跑启用态取证
EXPECT_RENDER=1 VT_SEED_URL="$SEED_URL" python3 deploy/video-timeline/prod-verify.py
```

判据：打印 `ENABLE_ALL_PASS`，覆盖 render 入队 → 轮询 `/studio/generations/:id` 到终态 →
成功 → 画布生成独立 `vf_` 成片节点且草稿保留。
失败时脚本打印每步 HTTP 码与响应片段，按 `FAIL` 项定位；不要靠"看起来成功"放行。

## 回滚（回到禁用态）

```bash
ssh deploy-cvm 'cd /opt/lnkpi && \
  sed -i "s/^VIDEO_TIMELINE_RENDER_ENABLED=.*/VIDEO_TIMELINE_RENDER_ENABLED=false/" .env && \
  docker compose -f deploy/docker-compose.prod.yml --profile video-timeline stop video-timeline-worker && \
  docker compose -f deploy/docker-compose.prod.yml up -d --no-build --force-recreate api'
```

> ⭐ **不需要重建 web**：前端按钮读运行时能力位，api recreate 后刷新页面即回到禁用态。
> 旧版本 runbook 里的 `gh workflow run deploy.yml -f deploy_web_only=true`（不带 enable 变量）
> 已随本次改动**失效** —— 那是构建期开关时代的做法。

回滚后重跑无 `EXPECT_RENDER` 的 `prod-verify.py`，应得到 `DISABLED_ALL_PASS`；
并复核能力端点已下发 `videoTimelineRenderEnabled = False`。

## 已知非阻塞项

- `agent-canvas-tools.service.ts` 的 `voiceProfileRecord` 类型：本地 worktree 未跑
  `prisma generate` 时 tsc 会报 `PrismaService` 缺该字段；CI/deploy workflow 的
  Build 步骤均先执行 `pnpm --filter @lnkpi/server exec prisma generate`，生成后全绿。
  本地复现同样先跑 generate 即可，非代码缺陷。
