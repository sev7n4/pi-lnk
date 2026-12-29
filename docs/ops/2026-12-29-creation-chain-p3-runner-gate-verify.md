# 剧情七步创作链路 P3-M3 生产部署 + **runner 闸开闸**取证报告

> 日期：2026-12-29 · 范围：P3-M3（#1178，`ff45c9d89`）的合并 / 部署 / 开闸 / 生产取证
> 关联规格：`docs/superpowers/specs/2026-12-28-seven-step-chain-p3-design.md`（D5 / D5b / D15 / D15b / D16、AC-14 / AC-15 / AC-16）
> 关联计划：`docs/superpowers/plans/2026-12-28-seven-step-chain-p3.md`（C11b）
> 同形前作：`docs/ops/2026-12-29-creation-chain-p3-prod-verify.md`（P3-M1 轮，含 F12 / F13 两项实况）
> 探针：`scripts/prod-creation-chain-runner-gate-probe.mjs`（开闸取证）· `scripts/prod-creation-chain-strip-dom-probe.mjs`（web DOM 门控）

## 1. 结论摘要

- ✅ **P3-M3 已合并并上线**：PR #1178 squash 合入 master = `ff45c9d89a206a132fa8c00c01ae44cbccf532e9`；
  CI 绿；部署流水线 run `52447101260` success；生产 api 镜像 = `lnkpi-api:ff45c9d89…`。
  **上一轮登记的 F12 / F13 两项阻断已解除**（F12 = 补全未合入；F13 = 开闸首个 tick 必判死）。
- ✅ **runner 闸已在生产开启**：`/opt/lnkpi/.env` 第 86 行 `CREATION_CHAIN_RUNNER_ENABLED=true`
  （备份 `/opt/lnkpi/.env.bak.20261229-123808`）⇒ **必须 recreate 容器**才能生效（`env_file` 仅在创建时读取）
  ⇒ 已 recreate api 容器，容器内 `printenv` = `true`。
- ✅ **runner 活性已被生产数据证明**（不是「日志没报错」这种弱证据）：开闸前就存在的旧链
  `cmy84nkot0071r001mlcundk0` 在**开闸后第 1 个 tick**（04:38:38Z，距 recreate 约 30s）
  从 `running` 翻成 **`needs_repair` + S1.detail = `stage_artifact_timeout`**（V2）。
  ⇒ 「闸开 + 链被 tick + 上界判定跑过」三者同时成立，缺一即不可能出现该状态。
- ✅ **D16 建链即完成在生产成立**（V3c）：新建链 S1 = `done`、`artifactNodeId='story_row'`
  （**等于链自己 plan 契约里的 S1 `outputAnchor`**，非硬编码）、`artifactHash='664e07ef3919'`、
  `confirmed=1`、`currentStage='S2'`、**其余 6 阶段仍 `pending`**。
- ✅ **D15 等待语义在生产成立**（V4）：产物未沉淀 ⇒ 30s（6 个 tick）内链仍 `running`、S2 仍 `pending`、
  `detail` 为空、**链 `updatedAt` 逐毫秒未变**（1798519124565 → 1798519124565）⇒ 零状态改动、**不误判故障**。
- ✅ **AC-14 后半句「放入合规产物 ⇒ 下一 tick 自动推进」在生产成立**（V5d）：画布写入
  `全剧大纲 · 探针` 文本节点后，**下一 tick** S2 ⇒ `done`（锚点 = 该节点 id）、`currentStage` ⇒ **S3**、
  链 `updatedAt` 变化 ⇒ **直接**证明「runner tick 驱动了画布发现路径」（V4 的零写入态无痕，此处补上）。
- ✅ **D15b 等待上界（30 分钟）在生产成立**（V6，独立守候取证）：S3 自 04:39:18.549Z 起等待，
  在 **1800.283 s（= 30 min + 0.283 s，严格大于上界）** 后被 runner 翻成
  `needs_repair` + S3.detail = **`stage_artifact_timeout`** ⇒ 上界精确命中。
- ✅ **web 死链按钮修复在生产真实 DOM 成立**（D1–D5 + P1/P2，7/7）：生产页 `/workflow/cmy87um1p0001nt01bkc4ao69`
  链路条 7 行齐全；**S1 行零定位按钮**（其产出是 Story 行 ⇒ 渲染即死链）；**S2 行恰好 1 个定位按钮且指向真实
  画布节点 id**；全条链路定位按钮总数 = 1 ⇒ **判别式**成立（不是「按钮全坏」）。
- ⚠️ **本轮生产副作用（全部登记，不隐瞒）**：`.env` 新增 1 个键（已备份可回滚）；api 容器 **recreate 1 次**
  （约 30s 抖动，镜像未变）；新增 **1 个 Story + 1 个 Session + 1 条链 + 7 行阶段**（探针隔离环境）。
  **未删改任何既有业务数据**（旧链仅被 runner 推进到 `needs_repair`，未删行）。
- ⚠️ **M4 的「S1→S7 全链路」当前不可达**：代码核实 ⇒ **S6 / S7 零生产可达路径**
  （`setStageDirective` 全仓零非测试调用方 ⇒ 链推到 S6 必判死 `missing_stage_directive`）⇒
  可取证的最大范围是 **S1→S5**（其中 S4 需 agent 冻结审批、S5 需机检输入）。
  ⇒ 与 P3 规格「P3 同时闭环 I-6」的表述**不完全一致** ⇒ 已登记为待裁决项（§8 / §9.10），**本轮未改代码**。
- ⛔ **未取证项**（如实登记，见 §8 / §9）：`drama_long` 篇幅档未在生产落库；S3–S7 各阶段的生产发现行为未取证；
  **S4 冻结硬门**、**S7 付费执行硬门**未取证（需真实 UI + 额度）；等待上界（本轮 V6）单独取证。

## 2. 合并与部署流水线

| 环节 | 标识 | 结论 |
|---|---|---|
| PR | #1178（head `536aeb786` → base `cac202803`） | **MERGED**，`mergedAt=2026-12-29T04:14:00Z`，squash sha `ff45c9d89` |
| CI | run `52444930746` | **success**（4 个 check 全绿；`Build monorepo` 约 17 min） |
| 部署 | run `52447101260` | **success**（`Build API on CVM` 约 23 min 冷构建；`Deploy web to CVM` success） |

**合并前 base 对齐**（防「CI 绿但背书旧 base」）：

```json
{"baseRefOid":"cac2028038276dda88b91ced107a091856c3ba02","headRefOid":"536aeb7864c887fdebaca4e501a7c75f39a06a4b",
 "mergeable":"MERGEABLE","mergeStateStatus":"CLEAN"}
```

⇒ `baseRefOid` **等于**当时的 `origin/master`（`cac202803`）⇒ base 未漂移。

## 3. 线上代码在场性（要看**产物里有没有那段代码**，不是「镜像 tag 对了」就算数）

```console
$ ssh deploy-cvm 'docker inspect lnkpi-api --format "Image={{.Config.Image}} Status={{.State.Status}} Health={{.State.Health.Status}}"'
Image=lnkpi-api:ff45c9d89a206a132fa8c00c01ae44cbccf532e9 Status=running Health=healthy
```

逐符号在**容器内 dist** 命中（⛔ 不只看镜像 tag）：

| 符号 | 命中文件 | 用途 |
|---|---|---|
| `stage_artifact_timeout` | `/app/packages/shared/dist/creationChainStep.js` | D15b 上界 reason |
| `CHAIN_STAGE_ARTIFACT_WAIT_TIMEOUT_MS` | `/app/packages/shared/dist/creationChain.{d.ts,js}`、`creationChainStep.js` | 上界常量 |
| `s1_not_completed_at_creation` | `/app/apps/server/dist/agent/creation-chain.service.js` | S1 非建链完成 ⇒ 旧链判死 |
| `script_freeze_projection_failed` | `creation-chain.service.js`、`script-freeze-projection.service.js` | F-2 冻结投影失败 reason |
| `stage_artifact_legacy_ep_title` | `creation-chain.service.js`、`creationChainDiscovery.d.ts` | D14 旧形态 fail-closed |

> ⚠️ 口径提醒：`stage_artifact_timeout` 的 reason 串在 **shared** 侧，不在 server dist ⇒
> 只搜 `/app/apps/server/dist` 会得到**假空**（本轮实测踩过）。

## 4. 开闸操作（逐条命令，可复现）

### 4.1 为什么必须 recreate 容器

容器 env 由 `env_file: ../.env`（`deploy/docker-compose.prod.yml`）派生，**只在容器创建时读取**
⇒ `docker restart` / `docker compose restart` **不重读** env 文件 ⇒ 改完 `.env` 必须 `up --force-recreate`。

### 4.2 执行序列

```bash
# ① 备份（⛔ 不覆盖既有备份、不删）
cp -p /opt/lnkpi/.env /opt/lnkpi/.env.bak.20261229-123808

# ② 幂等 upsert（先删同名旧行再追加 ⇒ 不累积；⛔ 不 `>>` 直追加）
grep -v '^CREATION_CHAIN_RUNNER_ENABLED=' /opt/lnkpi/.env > /opt/lnkpi/.env.new
printf 'CREATION_CHAIN_RUNNER_ENABLED=true\n' >> /opt/lnkpi/.env.new
chmod 600 /opt/lnkpi/.env.new && mv /opt/lnkpi/.env.new /opt/lnkpi/.env && chmod 600 /opt/lnkpi/.env

# ③ 只重建 api 一个服务（⛔ 不加 --remove-orphans：会波及带 profile 的 video-timeline-worker）
cd /opt/lnkpi && LNKPI_API_IMAGE=lnkpi-api:ff45c9d89… \
  docker compose -f deploy/docker-compose.prod.yml up -d --no-build --force-recreate api
```

实测结果：

```console
before: api id=2649bf050f360d2db7d63a34fa5fd0fbcfde6f62b0ab9c21f621594c4306e99c
        worker id=2d497b67f6e4f0b4dcd0727cd84efc3de27d38ca90cb5a94bdb209f93b71d186
after : api id=13a20d278bf548df1509b78887567117ea3a00922b228c1d0a9ebce5c2abbc6f  (image 不变)
        worker id=2d497b67f6e4f0b4dcd0727cd84efc3de27d38ca90cb5a94bdb209f93b71d186  ← 未变 ✓
容器内: docker exec lnkpi-api printenv CREATION_CHAIN_RUNNER_ENABLED → true
```

⇒ **A.2 PASS**：闸已开且**只**重建了 api；vt-worker 容器 id 未变 ⇒ 零波及。

### 4.3 备份可回滚性核验（回滚前先验，别等出事才验）

```console
$ diff /opt/lnkpi/.env.bak.20261229-123808 /opt/lnkpi/.env
85a86
> CREATION_CHAIN_RUNNER_ENABLED=true
备份行数=85  当前行数=86     备份里闸键出现次数=0
备份里原有闸类键仍在：78:VIDEO_TIMELINE_RENDER_ENABLED=true / 84:DELIVERY_RUNNER_ENABLED=true
备份权限=-rw------- (600)
```

⇒ 差异**恰好一行** ⇒ 回滚 = `cp /opt/lnkpi/.env.bak.20261229-123808 /opt/lnkpi/.env` + recreate api，
**不会连带误伤**其它 env 键。

### 4.4 `.env` 键不会被后续部署覆盖（读代码核实，不靠推测）

- `deploy.yml` 的 Sync 步骤把既有 `.env` **备份后原样还原**（`cp .env /tmp/lnkpi.env.bak` → `mv` 回去）；
- `deploy/init-remote.sh` 明确「**保留已有** `/opt/lnkpi/.env`」；
- 流水线的 `Inject platform provider keys into CVM .env` 是**幂等 upsert**，只改 `STEPFUN_API_KEY` 一行。

⇒ 手写在 `.env` 里的闸键**能跨后续部署存活**。

## 5. 开闸取证（`scripts/prod-creation-chain-runner-gate-probe.mjs --verify`）

### 5.1 开闸**前**基线（`--precheck`，3/3 PASS，只读零污染）

```console
PASS  P1 闸未开：容器 env 里 CREATION_CHAIN_RUNNER_ENABLED 不是 "true"   {"envValue":"(未设置)"}
PASS  P2 生产库存在 running 链 {"total":1,"running":[{"id":"cmy84nkot0071r001mlcundk0","currentStage":"S1","updatedAt":1798513757310}]}
PASS  P3 runner 未在 tick：观测窗内 running 链 updatedAt 冻结 {"before":1798513757310,"after":1798513757310}
```

⇒ 开闸前 runner **确实没在 tick**（基线非空，后续「链被推进了」才有翻转意义）。

### 5.2 开闸**后**（`--verify --wait-sec 30`）：**10/11 PASS**（唯一 FAIL = V6 窗口不足，已由 §5.4 单独补齐 ⇒ 最终 **11/11**）

```console
PASS  V1 闸已开 {"envValue":"true"}
PASS  V2 runner 活性：存在被 tick 判为 needs_repair/stage_artifact_timeout 的链
      {"chains":[{"id":"cmy84nkot0071r001mlcundk0","state":"needs_repair","currentStage":"S1",
                  "updatedAt":1798519118543,"stageDetails":["S1:pending:stage_artifact_timeout"]}]}
PASS  V3a 隔离环境：新建 Story（自建 session） 201 {"storyId":"cmy87um1v0003nt01ntjvsk1k","sessionId":"cmy87um1p0001nt01bkc4ao69"}
PASS  V3b 建链成功 {"chainId":"cmy87um380004nt01md7bd2uj","storyId":"cmy87um1v0003nt01ntjvsk1k",
                   "format":"drama_short","state":"running","currentStage":"S2","stageCount":7}
PASS  V3c D16 建链即完成 {"s1OutputAnchorFromPlan":"story_row",
      "S1":{"status":"done","artifactNodeId":"story_row","artifactHash":"664e07ef3919","confirmed":1},
      "others":["S2:pending","S3:pending","S4:pending","S5:pending","S6:pending","S7:pending"]}
PASS  V4 D15 等待语义 {"state":"running","currentStage":"S2",
      "updatedAtBefore":1798519124565,"updatedAtAfter":1798519124565,
      "S2":{"status":"pending","artifactNodeId":null,"detail":null}}
PASS  V5a 基线：画布上尚无 S2 产物节点 {"nodeCount":1}
PASS  V5b 画布写入 PATCH /api/sessions/:id/canvas 200 {"applied":1,"nodeId":"probe-outline-1798519157086"}
PASS  V5c 复查画布：节点确实落库 {"type":"text","data":{"title":"全剧大纲 · 探针","content":"探针占位…"}}
PASS  V5d AC-14 后半句：放入合规产物 ⇒ 下一 tick 自动推进
      {"S2":{"status":"done","artifactNodeId":"probe-outline-1798519157086","artifactHash":"be048a0032f4","confirmed":1},
       "chainCurrentStage":"S3","updatedAtBefore":1798519124565,"updatedAtAfter":1798519158549}
FAIL  V6 D15b 等待上界（--wait-sec < 1800 ⇒ 本轮未覆盖） {"waitSec":30}
```

### 5.3 关键时序（把「tick 在跑」钉到毫秒）

| 时刻 (UTC) | 事件 | 证据 |
|---|---|---|
| 04:38:08 | `.env` 写入 + api 容器 recreate 完成 | `docker inspect` |
| 04:38:38 | **旧链被 tick 推进**（`updatedAt` 1798513757310 → 1798519118543） | V2 |
| 04:38:44 | 新链建出（S1=done / currentStage=S2） | V3 |
| 04:38:44 → 04:39:14 | 30s 观测窗：**链零变化** | V4 |
| 04:39:15 | 画布写入 S2 产物节点 | V5b |
| 04:39:18 | **下一 tick 把 S2 推成 done，链推进到 S3** | V5d |

### 5.4 D15b 等待上界（V6，单独守候取证）：**PASS**

`--verify --wait-sec 30` 那轮因窗口不足把 V6 标为「未覆盖」；随后用**独立守候**单独取证
（CVM 上 `sleep` 到点后查库，结果同时落 `/tmp/timeout-bound-result.txt`）：

```console
[wait] start 2026-12-29T04:43:29Z sleep 1740s
[check] 2026-12-29T05:12:29Z
{ "chain": { "id": "cmy87um380004nt01md7bd2uj", "state": "needs_repair", "currentStage": "S3",
             "createdAt": 1798519124565, "updatedAt": 1798520958832 },
  "elapsedSecSinceChainUpdatedAt": 191,
  "stages": [ { "stageId": "S1", "status": "done", "artifactNodeId": "story_row" },
              { "stageId": "S2", "status": "done", "artifactNodeId": "probe-outline-1798519157086" },
              { "stageId": "S3", "status": "pending", "detail": "stage_artifact_timeout" },
              { "stageId": "S4"…"S7", "status": "pending", "detail": null } ] }
V6 PASS: needs_repair + stage_artifact_timeout（等待上界生效）
```

**上界的毫秒级对账**（证明判的是「链级 `updatedAt`」而不是 stage 级，也不是别的量）：

| 量 | 值 | 换算 |
|---|---|---|
| 等待起点（链 `updatedAt`，= S2 推进那刻） | `1798519158549` | 2026-12-29T04:39:18.549Z |
| 触发时刻（链被翻成 `needs_repair` 那一刻） | `1798520958832` | 2026-12-29T05:09:18.832Z |
| 差值 | **1800.283 s** | **= 30 min + 0.283 s ⇒ 严格大于上界 1800 s ⇒ 超时成立** |
| 上界常量 | `CHAIN_STAGE_ARTIFACT_WAIT_TIMEOUT_MS = 30 * 60 * 1000` | shared 常量 |

⇒ ⛔ 注意 `S4…S7` 四行的 `updatedAt` 仍是**建链时刻**（1798519124566）⇒ 若判据误用 stage 级时间戳，
S3 的等待时长会被算成「建链至今」而非「进入等待至今」⇒ **本例两者都 > 30 分钟，无法区分** ⇒
「计时基准 = 链级 `updatedAt`」这一条**本轮生产未单独取证**（已在 shared 单测 + 变异 M-T/M-U 覆盖）。

### 5.5 探针的判别力（为什么这些断言不是「恒真」）

- **V2**：闸未开时链永远停在 `running` ⇒ `needs_repair + stage_artifact_timeout` 只能是 tick 跑出来的。
- **V4**：断言的是**具体状态位 + `updatedAt` 逐毫秒不变**，不是「没报错」。
  ⛔ 但零写入态**无痕** ⇒ 单靠 V4 不能证明「被 tick 过」⇒ 必须与 V2 合读，并由 **V5 提供直接证据**。
- **V5**：写画布后 S2 变 done ⇒ 只可能由 runner tick 驱动的发现路径造成。
  且 **V5b / V5c 都先验证写入确实落库** ⇒ 避免「写失败 ⇒ 发现不到 ⇒ 断言空转」。
- **隔离环境**：`POST /api/stories` 自建 session + Story ⇒ **不碰任何既有画布**；
  探针 Story 标题**故意不以「全剧大纲」开头**（否则 `storiesService.create` 播的种子节点
  `data.prompt` = 标题会被 S2 立刻命中 ⇒ 破坏「先等待、后放产物」的顺序）。

## 6. web DOM 门控取证（`scripts/prod-creation-chain-strip-dom-probe.mjs`，7/7 PASS）

```console
PASS  P1 Chrome CDP 可达 {"browser":"Chrome/159.0.8154.113"}
PASS  P2 同一 workflow 页无重复 tab {"tabCount":7}
PASS  D1 链路条已渲染 {"href":"http://119.29.173.89:8888/workflow/cmy87um1p0001nt01bkc4ao69","innerWidth":1440}
PASS  D2 七个阶段行都在 {"stepCount":7,
      "steps":[{"stageId":"S1","status":"done","locateIds":[]},
               {"stageId":"S2","status":"done","locateIds":["probe-outline-1798519157086"]},
               {"stageId":"S3","status":"pending","locateIds":[]}, …]}
PASS  D3 S1 行零定位按钮 {"S1":{"status":"done","locateIds":[]}}
PASS  D4 S2 行恰好一个定位按钮且指向真实画布节点 id {"S2":{"locateIds":["probe-outline-1798519157086"]}}
PASS  D5 全条链路定位按钮总数 = 1 {"totalLocateButtons":1}
```

> **判别式设计**：只断言「S1 无按钮」是**弱判据**（S2–S7 未产出时本来就没按钮 ⇒ 「全都没按钮」也会通过）。
> D4 要求「S2 恰好 1 个按钮且指向真实节点 id」⇒ 只有「按计划契约过滤 S1、同时保留真实节点锚点」的实现能同时满足。
> ⇒ 本项**补上了上一轮登记为未取证的「前端 DOM 门控」**。

> ⚠️ **CI 抓到的一个真问题（已修）**：本探针初版在文档注释里写了本机 Chrome 的绝对路径 ⇒
> 被仓库门禁 `scripts/lib/chrome-lifecycle.test.mjs`「顶层脚本不得硬编码真 Chrome 路径」判红
> （`Verify spec figures` job 的 FAILURE）。⇒ 已按仓库标准改写：**Chrome 自启动**（`resolveChromeBinary` +
> `buildChromeArgs` + `waitForCdp`）+ **优雅关闭**（`closeChromeGracefully`），脚本内零真路径。
> 改写后本地守卫 **13/13 PASS**，DOM 探针重跑 **7/7 PASS**（结论未变）。

## 7. 生产副作用登记（不隐瞒）

### 7.1 数据变更

| 表 | 上一轮后 | 本轮后 | 增量 | 来源 |
|---|---|---|---|---|
| `Session` | 1047 | 1049 | **+2** | 上一轮探针隔离会话 + 本轮探针隔离会话 |
| `Story` | 11 | 12 | **+1** | 本轮探针 Story（`cmy87um1v0003nt01ntjvsk1k`） |
| `CreationChain` | 1 | 2 | **+1** | 本轮探针链（`cmy87um380004nt01md7bd2uj`） |
| `CreationChainStage` | 7 | 14 | **+7** | 本轮探针链的 7 个阶段 |

- **既有业务数据零删改**；旧链 `cmy84nkot0071r001mlcundk0` 仅被 runner 推进到
  `needs_repair`（**未被删除**；它是上一轮的取证产物，无业务价值）。
- 探针链 `cmy87um380004nt01md7bd2uj` 取证后的终态 = `needs_repair` / `currentStage='S3'`
  （S3.detail=`stage_artifact_timeout`，即 §5.4 的上界取证**产物本身**）。
- ⛔ 未删生产数据（按纪律不删）。

### 7.2 配置与容器

| 项 | 变更 | 可回滚方式 |
|---|---|---|
| `/opt/lnkpi/.env` | 新增 `CREATION_CHAIN_RUNNER_ENABLED=true`（第 86 行，权限仍 600） | `cp /opt/lnkpi/.env.bak.20261229-123808 /opt/lnkpi/.env` + recreate api |
| api 容器 | **recreate 1 次**（id `2649bf05…` → `13a20d27…`，镜像未变，约 30s 抖动） | 再次 recreate |
| vt-worker 容器 | **未变**（id `2d497b67…`） | — |

## 8. M4 可达性边界（**代码核实**，直接决定 M4 的可取证范围）

P3 规格开篇写着「**P3 同时闭环 P2 遗留的 I-6**：`setStageDirective` 零生产调用方」。
本轮回生产前**逐阶段核实**生产可达性，结论是：**只闭环了一部分**。

| 阶段 | 生产可达路径 | 证据（回代码核实） |
|---|---|---|
| **S1** | ✅ 建链即完成（D16） | `creation-chain.controller.ts` 建链事务内标 `done` |
| **S2** | ✅ 画布发现：`全剧大纲` + `·` 文本节点 | `packages/shared/src/creationChainDiscovery.ts` |
| **S3** | ✅ 画布发现：`EP(\d{2}) 梗概` + `·` 文本节点 | 同上 |
| **S4** | ⚠️ 画布发现 `EP(\d{2}) 剧本` + **硬门需 agent 冻结审批** | `confirmHardStage('S4')` 硬要求 `facts.pendingScriptFreezeApproved`（否则抛 `script_freeze_approval_required`）⇒ **必须走 agent 的冻结提问流程**，不能纯 API 绕过 |
| **S5** | ⚠️ 画布发现 + **机检**（`data.storyboard`：`modelKey` / `table` / `assetNodeIds` / `nodeBindings`） | `verifyStoryboardMachineCheck`（`resolveVideoModelCapabilities` + `validateStoryboardTable`） |
| **S6** | ❌ **无任何生产路径** | 画布发现里 S6 = `not_discoverable` ⇒ 走 `markRepair('missing_stage_directive')`；而 `setStageDirective` **全仓零非测试调用方**（`Grep setStageDirective` 全仓命中只有 spec / 计划 / 测试） |
| **S7** | ❌ 同上（且额外需要付费交付执行） | 同上 |

⇒ **M4 的「S1→S7 全链路」在当前代码下不可达**：链最多能推进到 **S5**；
**S6 会在生产被判死（`missing_stage_directive`）**，除非先落地 S6/S7 的生产阶段执行器。
⇒ 这与 P3 规格「P3 同时闭环 I-6」的表述**不完全一致**（S2–S5 闭环了，S6–S7 没有）⇒
登记为**待用户裁决项**（见 §9.10），本轮**未改任何代码**。

## 9. 未取证项（如实登记）

1. **`drama_long` 篇幅档未在生产落库**（本轮建链均为 `drama_short`）。
2. **S3 / S4 / S5 / S6 / S7 各阶段的生产发现行为未取证**（本轮只推进到 S3 ⇒ S3 因缺
   `EP01 梗概 · …` 产物而进入等待）。
3. **S4 冻结硬门（`script_freeze`）未取证** —— 需真实冻结审批流程（`PendingInterruption` 答案）。
4. **S7 付费执行硬门（`hard_execute`）未取证** —— 需真实 UI 驱动 + 额度。
5. **P2 降级口径（`VIDEO_TIMELINE_RENDER_ENABLED` 关闭时的降级交付）未取证** —— 生产该开关为 `true`。
6. **`resolveChainLength` 旧链回落未取证** —— 生产暂无「无 `length` 的旧链」（P3-M1 之后的链都带 `length`）。
7. **S1 三锚点中的 memory / brief 节点未纳入机检**。
8. **`canvas_snapshot_unavailable` 仍判死**（D15 §7 待裁决项 5：是否也改成「等待」）—— **未裁决，未改**。
9. **等待上界数值硬编码 30 分钟、不可配置**（D15b 已裁决该数值，但未提供 env 化）。
10. ⭐ **S6 / S7 零生产可达路径**（见 §8）：`setStageDirective` 全仓零非测试调用方 ⇒ 生产链推到 S6 必判死
    ⇒ **M4 全链路目标当前不可达** ⇒ 待用户裁决：① 落地 S6/S7 阶段执行器（新建 P3-B）；② 或把 M4 目标
    收窄为「S1→S5」。**本轮未改任何代码**。

## 10. 复现命令

```bash
export LNKPI_BASE_URL=http://119.29.173.89:8888
export LNKPI_JWT_SUB=<生产用户 id>

# 开闸前基线（只读）
node scripts/prod-creation-chain-runner-gate-probe.mjs --precheck
# 开闸后取证
node scripts/prod-creation-chain-runner-gate-probe.mjs --verify --wait-sec 30 --json-out /tmp/gate-verify.json
# web DOM 门控（需先起 headless Chrome，见脚本头注释）
LNKPI_SESSION_ID=<有链的 sessionId> LNKPI_EXPECT_LOCATE_NODE=<真实画布节点 id> \
  node scripts/prod-creation-chain-strip-dom-probe.mjs
```
