# 剧情七步创作链路 P0–P2 生产部署取证报告

> 日期：2026-12-28 · 范围：P0（#1170）/ P1（#1172）/ P2（#1173）合并后的 api / web / pi-runtime 三条链
> 关联规格：`docs/superpowers/specs/2026-12-27-seven-step-creation-chain-architecture-design.md`、
> `docs/superpowers/specs/2026-12-28-seven-step-chain-p3-design.md`（D12 / D13）
> 关联计划：`docs/superpowers/plans/2026-12-28-seven-step-chain-p3.md`（Task 0 / M4）

## 1. 结论摘要

- **api / web 已上线**：api 容器镜像 = `lnkpi-api:608a179deb24f65634f8a7b809ce38d4471888f3`（= P2 sha），
  web dist 已含链路 UI 与 #1174/#1175 的最新 bundle。**api 停在 P2 sha 是正确行为**（#1174/#1175 只改
  `apps/web/**` ⇒ `deploy.yml` paths-filter 跳过 api 重建）。
- **pi-runtime 已补发**：P2 改了 3 个 `skills/**`（`drama-motion-video` / `drama-qc-review` / `drama-storyboard`），
  而 runtime 镜像**不含** `packages/` ⇒ 不补发则「CI 全绿但线上 skill 是旧口径」。已手工派发
  `runtime-deploy.yml`（tag=`d245a36b1`）并批准 `production-runtime` 闸门。
- ⚠️ **两条生产实况与规格假设不一致**（D12 F10 / F11），必须如实记录，见 §4。
- ⚠️ **P2 遗留 I-6 未闭环**：链在生产上**建得起来、但永不推进**（原因见 §5）。

## 2. 部署流水线（真实 run id 与结论）

| 流水线 | run | sha | 结论 |
|---|---|---|---|
| Deploy to Tencent Cloud（P1） | `52315552544` | `cdb078f11` | success |
| Deploy to Tencent Cloud（P2） | `52319200417` | `608a179de` | success |
| CI（P2 push） | `52319199992` | `608a179de` | success |
| CI（P2 PR） | `52316081701` | `af3a0f915` | success |
| Deploy（#1174） | `52320535550` | `1946d9ecc` | success |
| Deploy（#1175 / master HEAD） | `52333579555` | `d245a36b1` | success |
| Runtime Deploy（pi-runtime） | `52337726063` | `d245a36b1` | **success**（`production-runtime` 闸门已批准） |

### 2.1 pi-runtime 三重校验（镜像真伪只认 imageID digest == pod imageID）

| 判据 | 取证 | 结果 |
|---|---|---|
| `/healthz` 真版本 | `curl http://127.0.0.1:30100/healthz` | `{"status":"ok","service":"pi-runtime","version":"d245a36b1","pi":"0.85.1 (vendored…)","sessions":0}` ✅ |
| pod imageID | `kubectl -n pi-lnk-runtime get pods -o jsonpath='…imageID'` | `127.0.0.1:5000/pi-runtime@sha256:ba0be7751baa429654e29dd0b5209b23d4211486a72f146e02c54f9eaf105e35` |
| 本地镜像 Id | `docker inspect 127.0.0.1:5000/pi-runtime:d245a36b1 --format '{{.Id}}'` | `sha256:ba0be7751baa429654e29dd0b5209b23d4211486a72f146e02c54f9eaf105e35` ✅ **完全一致** |
| 镜像结构 | 层数 / 体积 | 11 层 / 623MB（与前一版 `c6e5fe48` 一致）✅ |

### 2.2 线上 pod 内 skill 版本实证（⛔ 不是查镜像，是查**正在跑的 pod**）

| skill | 线上 pod 内版本 | P2 期望 |
|---|---|---|
| `drama-qc-review` | `0.4.0` ✅ | 0.3.0 → 0.4.0（成片口径按渲染开关分档） |
| `drama-motion-video` | `0.9.1` ✅ | 0.9.0 → 0.9.1（同上） |
| `drama-storyboard` | `0.7.1` ✅ | 0.7.0 → 0.7.1 |
| `drama-script-writing` | `0.6.0` ✅ | P0 拆 S3 独立层（门禁 `verify-drama-s3-layer.ts` 锁 `0.6.0`） |
| 新口径标记 | `grep -c VIDEO_TIMELINE_RENDER_ENABLED /app/skills/drama-qc-review/SKILL.md` = **2** ✅ | 渲染开关分档文案已生效 |
| runtime 新代码 | `grep -c detectCrossToolMisroute …/dist/tools/write-intent-guard.js` = **1** ✅ | `feature_grep` 判据同串 |

## 3. 线上代码在场性（不是「镜像 tag 对了」就算数，要看**产物里有没有那段代码**）

| 判据 | 取证命令 | 结果 |
|---|---|---|
| P2 S7 fail-closed | `grep -c delivery_execution_unavailable /app/apps/server/dist/agent/creation-chain.service.js` | **1** ✅ |
| P2 S6 指纹比对 | `grep -c delivery_plan_anchor_drift …/creation-chain.service.js` | **1** ✅ |
| P2 降级契约 | `grep -c DEGRADE_DELIVERABLE_ELEMENTS /app/packages/shared/dist/degradeDeliveryContract.js` | **4** ✅ |
| P2 降级双口径 | `grep -o "checkDegradeDelivery\|checkRequiredProducts" …/degradeDeliveryContract.js` | 两个都在 ✅ |
| P0–P2 链路 UI | `grep -rl 'creation-chain-start' /opt/lnkpi/web/dist/assets/*.js` | `CanvasPage-CS9H6VoX.js` ✅ |

## 4. ⚠️ 两条生产实况（**与规格假设不一致，必须如实记录**）

### F10 `CREATION_CHAIN_RUNNER_ENABLED` 在生产**未设置** ⇒ 链永不 tick

- 证据：容器 env 无该键；`/opt/lnkpi/.env` 无该键（对比同文件 line 84 `DELIVERY_RUNNER_ENABLED=true`）。
- 机制：`CreationChainRunner.onModuleInit` 首行 `if (process.env.CREATION_CHAIN_RUNNER_ENABLED !== 'true') return`
  ⇒ timer 从不起 ⇒ `register()` 进活跃集合也没人消费。
- 生产症状：**链建起来后停在 `state='running'` / `currentStage='S1'` / S1 `pending`** —— 既不推进、也**不报错**
  （不是 `needs_repair`，因为 runner 压根没跑）。用户看到的是「S1 · 0/7 完成」永久停留。
- ⛔ **顺序红线**：**在 P3-B（画布发现器）落地之前绝不可开该闸** —— 开了之后每个新建链的第一个 tick
  就撞 `missing_stage_directive`（`setStageDirective` 仍无生产调用方）⇒ 批量落 `needs_repair`。
- ⇒ 「开闸」是一次**独立的、需用户单独授权**的生产变更（改 `/opt/lnkpi/.env` + 重启 api 容器）。

### F11 `VIDEO_TIMELINE_RENDER_ENABLED=true` 在生产**已开** ⇒ P2 降级口径不是生产路径

- 证据：`/opt/lnkpi/.env:78` = `true`（`deploy/docker/Dockerfile.api:113` 的默认 `false` 被覆盖）；
  `lnkpi-vt-worker` 容器在跑；`isVideoTimelineRenderEnabled()` 只认 `process.env` 字面量 `'true'`。
- 影响：生产上 S7 走的是 **`checkRequiredProducts`（渲染开：≥2 产物 + 审片报告）**，
  而**不是** P2 重点验收的 `checkDegradeDelivery`（降级：三要素 + 未出片 + 无禁词）。
- ⇒ **P2 AC-8「渲染关时不得声称已出片」的有效性由单测 + 门禁保证，不是在生产上验证过的**。
  报告与后续 M4 探针**不得**宣称「降级口径已在生产验证」。
- ⚠️ 「裁决 3 = 渲染开关保持 false」是「**本路线图不改开关**」的纪律，**不等于**生产当前是关的。
  翻转开关是运维决策，需单独授权。

## 5. I-6 的真实可达性（如实声明）

`setStageDirective` 全仓零非测试调用方 ⇒ 生产上没有阶段执行器。链路的可达性推演（已回代码核实）：

1. 建链 ⇒ `CreationChain` + 7 行 `CreationChainStage`（S1..S7 全部 `pending`），`state='running'`，`currentStage='S1'`；
2. `decideChainStep`：S1 `pending` + `confirmation='soft'` ⇒ **不挂起** ⇒ 返回 `dispatch S1`；
3. `executeDirective` ⇒ `stageDirectives.get(chainId)['S1']` = `undefined`（生产无写入方）
   ⇒ `resolveDirectiveTargets(undefined)` = `[]` ⇒ `targets.length === 0`
   ⇒ `markRepair(chainId,'S1','missing_stage_directive')`；
4. **但第 3 步在生产不会发生** —— runner 没开（F10）⇒ 链停在第 1 步的形态。

⇒ 结论：**P0–P2 的全部护栏（S1–S7 判定、S4 冻结、S7 诚实性、降级口径）在生产上目前仅「建链」这一步可达，
后续推进路径一条都没被走过。** P3-B（画布发现器）+ 开闸是把它们接上生产的最小面。

## 6. 生产数据快照（2026-12-28 16:34，容器内 sqlite `readOnly`）

| 表 | 值 |
|---|---|
| `CreationChain` | **0** 行（`by format` / `by state` 分组无行） |
| `CreationChain`（`storyId` 非空） | 0 行 |
| `Story` | 11 行（其中 **10 行有 `sessionId`** ⇒ 有 10 个剧情项目会话可建链） |
| `Session` | 1043 行 |

⚠️ **`CreationChain` = 0 意味着至今无人建过链** ⇒ 「生产 `CreationChain` 行数不增长」是**恒真判据**，
证明不了入口门在起作用 ⇒ 必须**主动在商业画布上触发建链**并断言「被拒 + 零行」（见 §7 探针）。

## 7. 入口门控探针（已交付基线）

脚本：`scripts/prod-creation-chain-entry-gate-probe.mjs`（P3 分支，尚未上线）

- `--baseline`（**零污染**）：只读路径 + 建链前行数快照。**故意不调 `?create=true`** ——
  P3-M1 上线前它会真的建链留下垃圾行，**且那行会让上线后的复测拿到「已存在的链」而返回 200**
  （C1 规定已存在的链照常返回）⇒ 看起来像「门没生效」⇒ **假绿**。
- `--verify`（上线后翻转取证）：商业画布建链 ⇒ 必须 **HTTP 400 + body 里 `reason='session_not_story_project'`**
  （断言**具体 reason 串**而非任意 4xx —— 端点挂了 / 鉴权挂了也是 4xx 会被误判成门生效）
  **且**读路径复查仍是 200+null **且**生产库行数零增长 **且**合法路径（有 Story 的 session）仍能建链
  （200 + `storyId` 非空 + `format` 在闭集 + 7 阶段）⇒ 证明门**只挡商业画布**。

**baseline 实跑结果（4/4 PASS）**：

```
PASS  建隔离会话（商业画布，无 Story 归属）      {"sessionId":"cmy7i6a2b008smu01krjmfvnt","status":201}
PASS  读路径：商业画布无链 ⇒ 200 + null         {"status":200,"body":""}
PASS  baseline：未调用 create ⇒ 行数零增长      {"before":0,"after":0}
PASS  baseline：不调 create-mode（避免污染 + 避免让上线后复测失真）
=== 汇总：4/4 PASS ===
```

⇒ baseline 证明：**端点可达、鉴权有效、链建链路径当前零行**。**但它不证明门存在**（门还没上线）。

## 8. 入口与服务健康

| 项 | 取证 | 结果 |
|---|---|---|
| 外网入口 | `curl http://119.29.173.89:8888/` | HTTP 200（1.55s） |
| 入口首页（CVM 本机） | `curl http://127.0.0.1:8888/` | HTTP 200，3671 bytes |
| API 健康 | `curl http://127.0.0.1:8888/api/health` | `{"ok":true,"service":"lnkpi-api","timestamp":"2026-12-28T16:34:28.358Z"}` |
| 容器 | `docker ps` | `lnkpi-api` / `lnkpi-vt-worker` 均 `Up (healthy)` |

## 9. 本报告**未**覆盖的部分（如实声明）

1. **P2 降级交付口径（`checkDegradeDelivery`）未在生产验证** —— 生产渲染开关是开的（F11），
   生产路径根本走不到降级分支。
2. **S1→S7 全链路推进未在生产验证** —— runner 未开（F10），且阶段执行器不存在（I-6）。
   ⇒ 这两项正是 **P3-M4** 的目标，需先落 **M3（画布发现器）**再开闸。
3. **商业画布建链被拒未在生产验证** —— P3-M1 尚未上线；§7 的 baseline 只证明探针本身有效。
4. **runtime 镜像的 skill 新口径未逐条比对** —— ❌ **本项已取证完毕**（见 §2.2）：线上 pod 内
   四个 drama skill 版本 + 新口径标记 + runtime 新代码**逐条实证通过**。
   （`feature_grep` 只能查 `dist/` ⇒ skills 以原始文件进镜像（`/app/skills/**`）⇒ 改用 pod 内直读比对。）

## 10. 复现命令

```bash
# 生产库计数（容器内 sqlite；容器无 curl/wget ⇒ 走 node --experimental-sqlite）
ssh deploy-cvm "docker exec -i lnkpi-api node --experimental-sqlite -" < <(cat <<'JS'
const {DatabaseSync}=require('node:sqlite');
const db=new DatabaseSync('/app/apps/server/data/lnkpi.db',{readOnly:true});
console.log(JSON.stringify(db.prepare('select count(*) c from CreationChain').get()));
JS
)

# 入口门控探针
cd .worktrees/creation-chain-p3
LNKPI_BASE_URL=http://119.29.173.89:8888 LNKPI_JWT_SUB=<userId> \
  node scripts/prod-creation-chain-entry-gate-probe.mjs --baseline
```
