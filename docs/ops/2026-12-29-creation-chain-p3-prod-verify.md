# 剧情七步创作链路 P3 生产部署取证报告

> 日期：2026-12-29 · 范围：P3（#1177，`cac202803`）的 api / web 两条链
> 关联规格：`docs/superpowers/specs/2026-12-28-seven-step-chain-p3-design.md`
> 关联计划：`docs/superpowers/plans/2026-12-28-seven-step-chain-p3.md`
> 同形前作：`docs/ops/2026-12-28-creation-chain-p0-p2-prod-verify.md`

## 1. 结论摘要

- **P3 已上线且代码在场**：api 镜像 = `lnkpi-api:cac2028038276dda88b91ced107a091856c3ba02`（= master `cac202803`），
  6 个 P3 符号**逐个在容器内 dist 命中**（A.2）；web dist 已含 P3 UI 产物（A.3）。
- **入口硬分流在生产成立**：商业画布建链 ⇒ **HTTP 400 + `reason='session_not_story_project'`**（不是任意 4xx），
  读路径复查仍 `200 + null`，生产库 `CreationChain` 行数**零增长**（0 → 0）；合法路径（Story session）建链成功
  ⇒ `storyId` 非空 + `format` 在闭集 + **7 个阶段都在**（B.4 / B.5）。
- ⚠️ **两条生产实况与 P3 预期不一致**，必须如实记录（§4）：
  **F12** P3-M3 的**补全**（D15 等待语义 + D16「S1 建链即完成」）**未合入 master** ⇒ 线上建链后
  `S1='pending'` / `state='running'` / `currentStage='S1'`（**实测复现**，见 B.6）；
  **F13** 一旦开 runner 闸，**链的第一个 tick 就会把 S1 判死**（`missing_stage_directive`）——
  容器 dist 已逐行确认，**开闸前必须先合 D15/D16**。
- ✅ **本轮零污染**：未改 `/opt/lnkpi/.env`、未重启容器、未开 runner 闸、未删改任何表数据。
  生产副作用仅：**+1 个 Session**（探针的隔离商业画布）+ **+1 条链 + 7 行阶段**（合法路径对照，预期内）。

## 2. 部署流水线（真实 run id 与结论）

| 流水线 | run | sha | 结论 |
|---|---|---|---|
| Deploy to Tencent Cloud（master HEAD = P3） | `52427713649` | `cac202803` | **success** |

`gh run view 52427713649`：

```json
{"conclusion":"success","createdAt":"2026-12-29T01:46:05Z","headBranch":"master",
 "headSha":"cac2028038276dda88b91ced107a091856c3ba02","name":"Deploy to Tencent Cloud",
 "status":"completed","updatedAt":"2026-12-29T02:00:45Z"}
```

job 级结论（同上命令 `-q '.jobs[] | "\(.name)\t\(.conclusion)"'`）：

```
Detect changes	success
Recover CVM only	skipped
Build API on CVM	success
Deploy web to CVM	success
```

## 3. 线上代码在场性（不是「镜像 tag 对了」就算数，要看**产物里有没有那段代码**）

### 3.1 镜像 / 容器

```
$ ssh deploy-cvm "docker inspect lnkpi-api --format '{{.Config.Image}} | id={{.Id}} | created={{.Created}}'"
lnkpi-api:cac2028038276dda88b91ced107a091856c3ba02 | id=36f99b3eae5f76e60a930e31b2c8a2c74758339fa5f5d27f3a5766bc30325f53 | created=2026-12-29T01:58:55.420087802Z

$ ssh deploy-cvm "docker ps --format '{{.Names}}\t{{.Image}}\t{{.Status}}'"
lnkpi-vt-worker	lnkpi-api:cac2028038276dda88b91ced107a091856c3ba02	Up About an hour (healthy)
lnkpi-api	lnkpi-api:cac2028038276dda88b91ced107a091856c3ba02	Up About an hour (healthy)
```

⇒ **A.1 PASS**：tag 前缀 = master `cac202803`，api / vt-worker 均 healthy。

### 3.2 P3 符号逐个命中（容器内 dist grep）

```
$ ssh deploy-cvm 'docker exec lnkpi-api grep -rn "<符号>" /app/apps/server/dist'   # + /app/packages/shared/dist
```

| 符号 | 命中行 | 结论 |
|---|---|---|
| `session_not_story_project` | `/app/apps/server/dist/agent/creation-chain.controller.js:55` `reason: 'session_not_story_project',`<br>`:56` `message: 'session_not_story_project：当前画布不属于任何剧情项目（Story），不得建立七步链路',`<br>`:65` `* **\`creationChain.create\` 之前**，查不到 ⇒ HTTP 400（reason=\`session_not_story_project\`）`<br>`:258` `* 「本用户的 Story 归属本 session」。查不到 ⇒ 400（reason=\`session_not_story_project\`）。` | ✅ |
| `discoverStageArtifacts` | `/app/apps/server/dist/agent/creation-chain.service.js:659` `const discovery = (0, shared_1.discoverStageArtifacts)(canvas, stageId);`<br>`/app/packages/shared/dist/creationChainDiscovery.js:6` `exports.discoverStageArtifacts = discoverStageArtifacts;`<br>`:115` `function discoverStageArtifacts(canvas, stageId) {` | ✅ |
| `legacyEpisodeTitles` | `creation-chain.service.js:664` `if (discovery.legacyEpisodeTitles.length) {`<br>`creationChainDiscovery.js:105` `legacyEpisodeTitles: [],`<br>`:119` `return { outcome: 'not_discoverable', found: [], legacyEpisodeTitles: [], missingStoryboard: false };`<br>`:124` `const legacyEpisodeTitles = [];`<br>`:132` `legacyEpisodeTitles.push(titles[0]);`<br>`:166` `legacyEpisodeTitles,` | ✅ |
| `CHAIN_LENGTH_PROFILES` | `/app/packages/shared/dist/creationChain.js:3` `exports.CHAIN_LENGTH_PROFILES = exports.CHAIN_STAGE_IDS = void 0;`<br>`:16` `exports.CHAIN_LENGTH_PROFILES = {`<br>`:59` `const length = exports.CHAIN_LENGTH_PROFILES[format];`<br>`:86` `const fallback = exports.CHAIN_LENGTH_PROFILES[plan.format];`<br>`:150` `errors.push(...lengthProfileErrors(p.length, exports.CHAIN_LENGTH_PROFILES[p.format]));`<br>`creationChain.d.ts:41` `export declare const CHAIN_LENGTH_PROFILES: Record<ChainFormat, ChainLengthProfile>;` | ✅ |
| `episode_count_mismatch` | `creation-chain.service.js:678` `return this.markRepair(chainId, stageId, 'episode_count_mismatch');` | ✅ |
| `story_row` | `/app/packages/shared/dist/creationChain.js:33` `S1: 'story_row',`<br>`:44` `S2: ['story_row'],`<br>`creationChain.d.ts:6` `export type ChainArtifactKind = 'brief' \| 'story_row' \| 'outline_text' \| …` | ✅ |

**容器内编译后的篇幅常量逐字**（`docker exec lnkpi-api sed -n '10,30p' /app/packages/shared/dist/creationChain.js`）：

```js
exports.CHAIN_STAGE_IDS = ['S1', 'S2', 'S3', 'S4', 'S5', 'S6', 'S7'];
exports.CHAIN_LENGTH_PROFILES = {
    drama_short: {
        episodeDurationSec: { min: 60, max: 90 },
        episodeChars: { min: 150, max: 220 },
    },
    drama_long: {
        actRatios: [0.25, 0.5, 0.25],
        minVisualBeats: 9,
    },
};
```

⇒ **A.2 PASS**：P3 三件事（入口硬分流 / 篇幅参数 / 画布发现器）**代码全部在场**，数值逐字一致
（短剧 60–90 秒 / 150–220 字；长剧三幕 0.25/0.5/0.25 + 最少 9 beat）。
附带证据：`/app/packages/shared/dist/creationChain.js:85` `function resolveChainLength(plan) {`（唯一安全读入口也在场）。

### 3.3 web dist P3 产物

```
$ ssh deploy-cvm 'ls -la /opt/lnkpi/web/dist'      # mtime Dec 29 09:47（P3 部署时刻）
$ ssh deploy-cvm 'grep -rl "creation-chain" /opt/lnkpi/web/dist/assets/*.js'
/opt/lnkpi/web/dist/assets/CanvasPage-DmRJQ4mZ.js
/opt/lnkpi/web/dist/assets/stories-api-D4Cr2gUV.js
```

| 判据 | 命中 | 结论 |
|---|---|---|
| `creation-chain-start`（入口 testid） | `CanvasPage-DmRJQ4mZ.js` × 1 | ✅ |
| 篇幅二选一文案 | `CanvasPage-DmRJQ4mZ.js`：`短剧"`、`长剧集"` | ✅ |
| `drama_short` / `drama_long` | `CanvasPage-DmRJQ4mZ.js` 各 × 1 | ✅ |
| 建链参数 `create=true` / `format=` | `stories-api-D4Cr2gUV.js` 各 × 1 | ✅ |
| **UI 门控读法** `stories?sessionId=` | `stories-api-D4Cr2gUV.js` | ✅ |
| web 入口 HTTP 200 | `curl -o /dev/null -w '%{http_code}' http://119.29.173.89:8888/` ⇒ `HTTP 200 3671B`；`<title>超创平台 - AI 无限画布创作</title>` | ✅ |

⇒ **A.3 PASS**。

## 4. ⚠️ 生产实况（**与 P3 预期不一致 / 需用户裁决，必须如实记录**）

### F12 P3-M3 的**补全**（D15 等待语义 + D16「S1 建链即完成」）**未合入 master**

- 证据（仓库侧，只读）：`git log --oneline master..feat/creation-chain-p3`（**本地**分支，checkout 于
  `.worktrees/creation-chain-p3`）比 master 多 3 个 commit：
  ```
  8fd9920bc fix(web): P3 链路条 S1 定位按钮不渲染死链（story_row 非画布节点）
  12c7a8b37 docs(chain): 纠正「按用户裁决改为等待」的失实表述
  7ffe1cc0d feat(chain): P3-M3 补全（产物未就绪⇒等待 + S1 建链即完成）
  ```
  ⇒ `origin/feat/creation-chain-p3`（`a793cc074`）的 tree 与 master **完全相同**
  （`git rev-parse master^{tree} origin/feat/creation-chain-p3^{tree}` ⇒ 两者均为 `3a5468b4…`），
  未合入的**只有本地 worktree 上那 3 个 commit**。
- 证据（生产侧，本次实测复现）：本轮建出的链 **`S1='pending'` / `state='running'` / `currentStage='S1'`**
  （见 §6.2 完整事实）⇒ **线上跑的确实是「无 D15/D16」那一版**。
- ⇒ 与任务前提一致，但这是**实测确认**，不是转述。

### F13 ⚠️ **开闸即判死**：一旦 `CREATION_CHAIN_RUNNER_ENABLED=true`，链的第一个 tick 会把 S1 打成 `needs_repair`

容器内 dist 逐行（`docker exec lnkpi-api sed -n '650,700p' /app/apps/server/dist/agent/creation-chain.service.js`）：

```js
// S1 / S6 / S7 不需发现 ⇒ 沿用既有「无指令」语义（回归红线）。
if (discovery.outcome === 'not_discoverable') {
    return this.markRepair(chainId, stageId, 'missing_stage_directive');
}
```

且 `executeDirective` 在**没有进程内 directive**（生产常态）时**必走**发现路径
（`creation-chain.service.js:328` `return this.executeDiscoveredStage(chainId, sessionId, plan, facts, decision);`）。

⇒ **S1 属于 `not_discoverable`** ⇒ master 版（无 D15/D16）第一个 tick 必然
`markRepair(chainId,'S1','missing_stage_directive')` ⇒ 链落终态 `needs_repair`，
**且 `needs_repair` 不自动重试** ⇒ 用户之后真的把产物产出到画布上，链也**不会自己恢复**。
这正是 D15（「产物未就绪 ⇒ 等待」而不是判死）与 D16（「建链即把 S1 标 done、链从 S2 起步」）
要修的东西 ⇒ **开闸前必须先合 D15/D16**（本轮⛔ 未开闸、未改 env）。

### F14 画布发现器的**运行时行为**在生产上**从未被执行过一次**

- `discoverStageArtifacts` / `legacyEpisodeTitles` / `episode_count_mismatch` 三个符号**代码在场**（§3.2 ✅），
  但**调用链不可达**：runner 未开（F15）⇒ tick 永不动 ⇒ 发现路径永不被触发。
- ⇒ **代码在场 ≠ 行为在生产验证过**：`stage_artifact_legacy_ep_title`（旧形态分集标题 fail-closed）与
  `episode_count_mismatch`（S3/S4 集数核验）两条判据**至今在生产上零执行**。

### F15 `CREATION_CHAIN_RUNNER_ENABLED` 在生产**仍未设置** ⇒ 链不会 tick（实测：70s 内零推进）

```
$ ssh deploy-cvm 'grep -c "CREATION_CHAIN" /opt/lnkpi/.env'
0                       # ← 整个 .env 里没有任何 CREATION_CHAIN_* 键（不只是缺那一个）
$ ssh deploy-cvm 'grep -n "CREATION_CHAIN_RUNNER_ENABLED" /opt/lnkpi/.env'
（无输出，exit=1）
$ ssh deploy-cvm 'docker exec lnkpi-api printenv CREATION_CHAIN_RUNNER_ENABLED'
（无输出，exit=1）    # 容器 env 也没有
$ ssh deploy-cvm 'docker exec lnkpi-api grep -n "CREATION_CHAIN_RUNNER_ENABLED" /app/apps/server/dist/agent/creation-chain.runner.js'
18: * - 默认关闭（`CREATION_CHAIN_RUNNER_ENABLED === 'true'` 才起 timer），
57:        if (process.env.CREATION_CHAIN_RUNNER_ENABLED !== 'true')
```

**实测不推进**（tick 间隔 = 5s，`DEFAULT_TICK_INTERVAL_MS 5_000`）：

```
t0  2026-12-29T03:10:38.969Z  {"id":"cmy84nkot0071r001mlcundk0","state":"running","currentStage":"S1","updatedAt":1798513757310,"nonPending":0}
t1  2026-12-29T03:11:49.667Z  {"id":"cmy84nkot0071r001mlcundk0","state":"running","currentStage":"S1","updatedAt":1798513757310,"nonPending":0}
```

⇒ 70s ≈ 14 个 tick 窗口内 `updatedAt` **逐毫秒未变**、非 pending 阶段数 = 0。

### F16 `VIDEO_TIMELINE_RENDER_ENABLED=true` 在生产**已开** ⇒ S7 走渲染路径而非降级路径（与 P0–P2 F11 一致，仍成立）

```
$ ssh deploy-cvm 'grep -n "VIDEO_TIMELINE_RENDER_ENABLED" /opt/lnkpi/.env'
78:VIDEO_TIMELINE_RENDER_ENABLED=true
$ ssh deploy-cvm 'grep -n "DELIVERY_RUNNER_ENABLED" /opt/lnkpi/.env'   # 对照组
84:DELIVERY_RUNNER_ENABLED=true
$ ssh deploy-cvm 'docker exec lnkpi-api printenv VIDEO_TIMELINE_RENDER_ENABLED'
true
```

⇒ 生产上 S7 走 `checkRequiredProducts`（渲染开），**不是** P2 重点验收的 `checkDegradeDelivery`。
**P2 降级口径的有效性仍只由单测 + 门禁保证，未在生产验证。**

## 5. 入口硬分流（B 组）

### 5.1 官方探针（`scripts/prod-creation-chain-entry-gate-probe.mjs --verify`，**已随 P3 合入 master**）

```
$ LNKPI_BASE_URL=http://119.29.173.89:8888 LNKPI_JWT_SUB=cmrn3ghmt000hpi01fdl0gkjp \
  node scripts/prod-creation-chain-entry-gate-probe.mjs --verify
[probe] mode=verify base=http://119.29.173.89:8888
PASS  建隔离会话（商业画布，无 Story 归属）
      {"sessionId":"cmy84njh9006yr001tms60m9k","status":201}
PASS  读路径：商业画布无链 ⇒ 200 + null（端点可达 / 鉴权有效 / 零写库）
      {"status":200,"body":""}
PASS  create-mode：商业画布被拒 ⇒ 400 + reason=session_not_story_project
      {"status":400,"reason":"session_not_story_project","body":"{\"reason\":\"session_not_story_project\",\"message\":\"session_not_story_project：当前画布不属于任何剧情项目（Story），不得建立七步链路\"}"}
PASS  复查读路径：仍 200 + null ⇒ 拒绝后零 CreationChain 行
      {"status":200,"body":""}
PASS  生产库 CreationChain 行数：商业画布建链尝试后零增长
      {"before":0,"after":0}
PASS  合法路径对照：有 Story 的 session 建链 ⇒ 200 + storyId 非空 + format 闭集 + 7 阶段
      {"status":200,"storyId":"cmy6qj7q3073kuo01h4693ir8","format":"drama_short","stageCount":7,"body":"{\"id\":\"cmy84nkot0071r001mlcundk0\",\"sessionId\":\"cmy5kwd1s0280uo01p9b5j9il\",\"storyId\":\"cmy6qj7q3073kuo01h4693ir8\",\"format\":\"drama_short\",\"state\":\"running\",\"currentStage\":\"S1\",\"planDigest\":\"f5d195cf548d\",\"plan\":{\"format\":\"drama_short\",\"stages\":[{\"stageId\":\"S1\",\"inputAnchor\":[\"brief\"],\"outputAnchor\":\"st"}
=== 汇总：6/6 PASS ===
EXIT=0
```

⇒ **B.4 / B.5 PASS（6/6）**。注意探针断言的是**具体 reason 串**（不是任意 4xx），
且**前后各读一次路径** + **行数快照 0→0** ⇒ 排除「端点挂了被误判成门生效」的假绿。

### 5.2 补充只读/零建链断言（一次性脚本放 `/tmp`，**未提交到仓库**）

| 场景 | HTTP | body | 判定 |
|---|---|---|---|
| 已建链纯读（无 create） | 200 | 完整链体（见 §6.2） | ✅ |
| 已建链 + `?format=drama_long` | 200 | `format` 仍 `drama_short` | ✅ 链内 format 不可切换 |
| 商业画布 + `?create=true&format=drama_long` | **400** | `{"reason":"session_not_story_project",…}` | ✅ Story 门照旧 |
| 商业画布 + `?create=true&format=bogus` | **400** | `{"reason":"invalid_chain_format","message":"invalid_chain_format：format 必须是 drama_short / drama_long"}` | ✅ format 闭集 |
| 商业画布纯读 + `?format=bogus` | 200 | `null` | ✅ F1：读路径不看 format |
| 商业画布 + `?create=true`（复测） | **400** | `session_not_story_project` | ✅ 零建链 |

⇒ **format 闭集**与**Story 门**的先后次序实测为：**format 校验在前**（`parseChainFormat` 在事务前），
`bogus` 先被拦；合法 format 才走到事务内的 Story 门。

### 5.3 UI 门控的后端依赖（只读，数据面）

```
GET /api/stories?sessionId=cmy84njh9006yr001tms60m9k   （商业画布）
HTTP 200  {"code":0,"message":"ok","data":[]}

GET /api/stories?sessionId=cmy5kwd1s0280uo01p9b5j9il   （剧情画布）
HTTP 200  {"code":0,"message":"ok","data":[{"id":"cmy6qj7q3073kuo01h4693ir8","userId":"cmrn3ghmt000hpi01fdl0gkjp",
        "title":"未命名项目","sessionId":"cmy5kwd1s0280uo01p9b5j9il","episodeCount":1,"contentHash":"bd89585873fc",…}]}
```

⇒ UI 门控所依赖的判据同源读法**在生产可用**（商业画布空 / 剧情画布有 Story）。
⚠️ **但「商业画布不渲染 `creation-chain-start`」这条 DOM 断言本轮未取证**（无浏览器/CDP 探针）——
只证明了数据面，未证明渲染层。

## 6. 库内状态快照（C 组）

### 6.1 建链**前**（探针 baseline 时刻，2026-12-29T03:05Z）

| 表 | 值 |
|---|---|
| `CreationChain` | **0** 行（by state / by currentStage / by format 分组均无行） |
| `CreationChainStage` | **0** 行 |
| `Story` | 11 行（**10 行有 `sessionId`**） |
| `Session` | 1046 行 |

### 6.2 建链**后**（本轮合法路径对照建出的那 1 条链 = **B.6 完整事实**）

```
CreationChain (chain_total=1)
 id          = cmy84nkot0071r001mlcundk0
 sessionId   = cmy5kwd1s0280uo01p9b5j9il
 storyId     = cmy6qj7q3073kuo01h4693ir8     ← 非空（P3-M1 storyId 落库生效）
 format      = drama_short
 state       = running
 currentStage= S1
 planDigest  = f5d195cf548d
 createdAt   = 1798513757310
 updatedAt   = 1798513757310

CreationChainStage (stage_total=7)  —— 7 个阶段全在
 S1 pending  artifactNodeId=null  artifactNodeIds=null  confirmed=0  autoRerunCount=0  detail=null
 S2 pending  artifactNodeId=null  artifactNodeIds=null  confirmed=0  autoRerunCount=0  detail=null
 S3 pending  artifactNodeId=null  artifactNodeIds=null  confirmed=0  autoRerunCount=0  detail=null
 S4 pending  artifactNodeId=null  artifactNodeIds=null  confirmed=0  autoRerunCount=0  detail=null
 S5 pending  artifactNodeId=null  artifactNodeIds=null  confirmed=0  autoRerunCount=0  detail=null
 S6 pending  artifactNodeId=null  artifactNodeIds=null  confirmed=0  autoRerunCount=0  detail=null
 S7 pending  artifactNodeId=null  artifactNodeIds=null  confirmed=0  autoRerunCount=0  detail=null

分布
 CreationChain by state        : { running : 1 }
 CreationChain by currentStage : { S1 : 1 }
 CreationChain by format       : { drama_short : 1 }
 CreationChainStage by status  : { pending : 7 }
 CreationChain storyId 非空     : 1
 Story                          : 11 行（10 行有 sessionId）
 Session                        : 1047 行（1046 → 1047：探针新建的隔离商业画布）
```

落库的 `planJson`（**篇幅参数确实进计划**）：

```json
{"format":"drama_short","stages":[…S1 outputAnchor:"story_row"…],
 "gates":{"soft":"S1","hardFreeze":"S4","hardExecute":"S7"},
 "length":{"episodeDurationSec":{"min":60,"max":90},"episodeChars":{"min":150,"max":220}}}
```

⇒ **C.7 / C.8 / C.9 PASS**（数据已取全）。

### 6.3 该链的关联 Story（供集数核验对照）

```
Story id=cmy6qj7q3073kuo01h4693ir8  title=未命名项目  sessionId=cmy5kwd1s0280uo01p9b5j9il
      episodeCount=1  status=draft  lockedVersion=1
```

⚠️ **`episodeCount = 1`** ⇒ master 的集数核验条件是 `episodeCount > 1` 才核验
（容器 dist：`if (episodeCount > 1 && discovery.found.length !== episodeCount)`）
⇒ **即便 S3/S4 被跑到，这条链也永远不会触发 `episode_count_mismatch`**。

## 7. 入口与服务健康（D 组）

| 项 | 取证 | 结果 |
|---|---|---|
| api 健康（外网） | `curl http://119.29.173.89:8888/api/health` | `{"ok":true,"service":"lnkpi-api","timestamp":"2026-12-29T03:14:05.937Z"}` ✅ |
| api 健康（CVM 本机） | `curl http://127.0.0.1:8888/api/health` | `{"ok":true,"service":"lnkpi-api",…}` ✅ |
| web 入口（外网） | `curl http://119.29.173.89:8888/` | HTTP 200，3671B，0.046s ✅ |
| web 入口（CVM 本机） | `curl http://127.0.0.1:8888/` | HTTP 200，3671B ✅ |
| runtime 健康 | `curl http://127.0.0.1:30100/healthz` | `{"status":"ok","service":"pi-runtime","version":"d245a36b1","pi":"0.85.1 (vendored…)","sessions":0}` ✅ |
| 容器 | `docker ps` | `lnkpi-api` / `lnkpi-vt-worker` / `lnkpi-segment` / `lnkpi-matting` 均 Up(healthy) ✅ |

⇒ **D.12 PASS**。（runtime 版本仍是 `d245a36b1` —— 本轮 P3 未改 `skills/**` / `packages/**` 镜像面，
故 runtime 无需补发；**本轮未对 runtime 做 P3 级取证**，见 §8。）

## 8. 本报告**未**覆盖的部分（如实声明，⛔ 不得当作「通过」）

1. **`drama_long` 篇幅档在生产的落库形态 —— 未取证**。受「只允许建 1 条链」约束，本轮只建了 `drama_short` 一条；
   `drama_long`（三幕 0.25/0.5/0.25 + `minVisualBeats: 9`）**只证明了常量在场**（§3.2），
   **没有在生产落过库**。
2. **画布发现器的运行时行为 —— 未取证**：`stage_artifact_legacy_ep_title`、`episode_count_mismatch`
   两条 fail-closed 判据在生产**零执行**（runner 未开 ⇒ tick 永不动）。
3. **前端 DOM 门控 —— 未取证**：只证明 `GET /api/stories?sessionId=` 的数据面（§5.3），
   未用浏览器/CDP 断言「商业画布不渲染 `creation-chain-start`」「剧情画布渲染篇幅二选一」。
4. **S1→S7 全链路推进 —— 未取证**：runner 未开（F15）+ 阶段执行器在生产不存在（沿用 P0–P2 I-6）。
5. **P2 降级交付口径（`checkDegradeDelivery`）—— 未取证**：生产渲染开关是开的（F16），生产路径走不到降级分支。
6. **pi-runtime 的 P3 级取证 —— 未做**：本轮范围是 P3 的 api / web；runtime 版本仍是 `d245a36b1`
   （P3 未改 runtime 镜像面），**未做 pod 内 skill 版本逐条比对**。
7. **`drama_long` 链内 format 不可切换 —— 只验了 `drama_short` 链读 `?format=drama_long` 仍返回 `drama_short`**；
   长剧链本身不存在，无从对照。
8. **`planJson` 的「摘要覆盖篇幅参数」双口径 —— 未取证**：`length` 进计划已实测（§6.2），
   但「既有链（无 length）经 `resolveChainLength` 回落」这条兼容路径在生产无既有链可验。

## 9. 生产副作用清单（最小化声明）

| 变更 | 数量 | 说明 |
|---|---|---|
| 新增 `Session` | +1（`cmy84njh9006yr001tms60m9k`） | 官方探针为建隔离商业画布而建（`POST /api/sessions` 201） |
| 新增 `CreationChain` | +1（`cmy84nkot0071r001mlcundk0`） | **合法路径对照**，任务书明确允许 |
| 新增 `CreationChainStage` | +7（全部 pending） | 随链创建 |
| 修改/删除任何表数据 | **0** | 全程 `readOnly:true` 打开 sqlite |
| `/opt/lnkpi/.env` | **未改** | 只 `grep` / `grep -c` |
| 容器重启 | **未做** | |
| `CREATION_CHAIN_RUNNER_ENABLED` | **未设置**（等用户裁决） | |
| 仓库 | 仅新增本报告文件 | **未改代码 / 未提交 / 未 push / 未开 PR** |

## 10. 待用户裁决（⛔ 本轮未执行）

1. **D15/D16 是否合入 master**（本地 `feat/creation-chain-p3` @ `8fd9920bc`，3 个 commit）——
   **建议先合再开闸**：master 版一开闸就会把链打成 `needs_repair`（F13）。
2. **是否开 runner 闸**（改 `/opt/lnkpi/.env` + 重启 api 容器）—— 需单独授权；本轮⛔ 未动。
3. **`drama_long` 链是否要建一条**（补 §8-1 的取证缺口）—— 需单独授权（本轮已用满「只建 1 条链」额度）。
4. **`VIDEO_TIMELINE_RENDER_ENABLED`** 保持 `true`（沿用「本路线图不改开关」纪律）。

## 11. 复现命令

```bash
# ① 部署在场性（镜像 + 6 个符号）
ssh deploy-cvm "docker inspect lnkpi-api --format '{{.Config.Image}} | id={{.Id}}'"
ssh deploy-cvm 'docker exec lnkpi-api grep -rn "session_not_story_project" /app/apps/server/dist'
ssh deploy-cvm 'docker exec lnkpi-api grep -rn "discoverStageArtifacts\|legacyEpisodeTitles" /app/apps/server/dist'
ssh deploy-cvm 'docker exec lnkpi-api grep -rn "CHAIN_LENGTH_PROFILES\|story_row" /app/packages/shared/dist'
ssh deploy-cvm 'docker exec lnkpi-api grep -rn "episode_count_mismatch" /app/apps/server/dist'

# ② 入口硬分流（官方探针；--verify 会真建 1 条链）
cd /Users/4seven/workspace/pi-lnk
LNKPI_BASE_URL=http://119.29.173.89:8888 LNKPI_JWT_SUB=cmrn3ghmt000hpi01fdl0gkjp \
  node scripts/prod-creation-chain-entry-gate-probe.mjs --verify

# ③ 库内快照（容器内 sqlite；容器无 curl/wget ⇒ 走 stdin 管道）
ssh deploy-cvm "docker exec -i lnkpi-api node --experimental-sqlite -" <<'JS'
const {DatabaseSync}=require('node:sqlite');
const db=new DatabaseSync('/app/apps/server/data/lnkpi.db',{readOnly:true});
const q=(s)=>db.prepare(s).all();
console.log(JSON.stringify({
  chain:q("select id,sessionId,storyId,format,state,currentStage,planDigest from CreationChain"),
  byState:q("select state,count(*) c from CreationChain group by state"),
  byStage:q("select currentStage,count(*) c from CreationChain group by currentStage"),
  byFormat:q("select format,count(*) c from CreationChain group by format"),
  stages:q("select chainId,stageId,status from CreationChainStage order by stageId"),
  stageByStatus:q("select status,count(*) c from CreationChainStage group by status"),
  story:q("select count(*) c from Story"),
},null,1));
JS

# ④ 实况（F15 / F16，只读）
ssh deploy-cvm 'grep -c "CREATION_CHAIN" /opt/lnkpi/.env'
ssh deploy-cvm 'grep -n "VIDEO_TIMELINE_RENDER_ENABLED\|DELIVERY_RUNNER_ENABLED" /opt/lnkpi/.env'

# ⑤ 分支差异（F12，只读）
git log --oneline master..feat/creation-chain-p3
git rev-parse master^{tree} origin/feat/creation-chain-p3^{tree}
```
