# 提示词单一真相与分层自愈（L1' / G-0）设计规格

> 来源：`docs/discussion/2026-12-23-agent-architecture-evolution-review.md` §2 D1 + D3（能力上限三堵墙中的两堵）。
> 本单做**地基**：让「模型看到的 prompt」与「被评测的 prompt」成为**同一份**，并让**提示词预算**从「余量 2 字符」回到可增量。
> 基线：`origin/master` `397f57d65`；分支 `fix/prompt-single-truth`。

## 0. 配图索引

| 图号 | 类型 | 说明 | 章节 | 用途 |
|---|---|---|---|---|
| 图 1 | 内嵌 Mermaid | 提示词预算死锁链与本单打断点 | §4.1 | 理解为何「先下沉、后减点名」顺序不可颠倒 |
| 图 2 | 内嵌 Mermaid | prompt 单一真相装配链（生产 ↔ eval 收敛到同一函数） | §4.2 | 验收「eval 测的就是生产」 |
| 图 3 | 内嵌 Mermaid | L1' 门禁自愈状态机（常驻集 vs 声明集） | §5.2 | 验收「门禁态不留残缺声明集」 |

## 1. 目标

1. **提示词预算可增量**：`core+writeTools+genTools` 静态段从 **3198/3200（余量 2）** 降到 **≤ 2700（余量 ≥ 500）**，
   使「新能力 ⇒ 必须先删一条旧规则」的死锁解除。
2. **prompt 单一真相**：eval 装配的静态段与生产装配的静态段**逐字节相等**（同一函数、同一输入），
   杜绝「测的是一个生产不存在的 prompt」。
3. **门禁自愈不残缺**：plan 门禁进出后，声明集与常驻集**恒等**（不产生「声明集缺常驻工具」的残缺形态）。

## 2. 范围（含明确不做）

### 2.1 本单做

- **P1 工具引导下沉（预算回收）**：把 `media_tool_policy` / `canvas_daily_ops` 中**逐字点名工具**的条文
  迁入对应工具的 `promptGuidelines`（B-3 既有机制，`promptGuidelines` 走 `registered` 全集静态渲染，
  **不占 L6 预算**），registry 侧删除同量文字 ⇒ L6 余量回升。
- **P2 prompt 单一真相**：把「静态段装配」抽成**生产与 eval 共用的单一函数**，
  删除 eval 侧 `PLAN_CONVENTION_TAIL` 副本（生产已于 C1 删除该教学段），
  并加**机检**断言 eval 装配结果 ≡ 生产装配结果。
- **P3 L1' 门禁自愈**：（**回代码核实后撤回** —— 见 §4.3「核实结论」：还原基线已由 L0 根治修复并有 13 条判据覆盖，本单**不改门禁代码**，只把「常驻集恒在」这条**不变量**补成显式机检）。

### 2.2 本单不做（明确排除）

- **不做 D2 画布变更预览**：那是产品级交互改造（需新协议 + 新 UI + 画布 ghost 层），
  与本单的地基性质正交，另立单。
- **不做 D4 subagent 能力分层 / D5 durable backport / D6 codemode**：均已在 review 报告登记，
  各自需要独立 spike 与授权，本单不夹带。
- **不做「常驻集收缩到 ≤28」**：收缩依赖 P1 完成后**重新评估**弱模型遵从度（0.0.29/0.0.30 教训：
  全量下沉后弱模型直调延迟工具、吃 vendor 硬编码 `Tool X is unavailable` 且无恢复路径）。
  本单只**回收预算**，不下沉工具 ⇒ 零行为变更风险。
- **不改 prompt-registry 的 `fallback.ts` 内嵌常量**：本单只做「文字从 registry 移到工具定义」的**同源迁移**，
  内嵌常量与磁盘规则必须同步（`prompt-lint` L7 逐字符比对守此红线），但**不新增规则内容**。
- **不迁 `pi-durable`、不升 `pi-agent-core`**：沿用 2026-12-22 裁决（本单不触碰版本面）。

## 3. 与既有规格的关系

| 既有规格 | 关系 |
|---|---|
| `2026-11-15-b3-tool-guidelines-design.md`（B-3 工具引导一等化） | **延续**：本单把 B-3 的「试点 3 工具」扩到 `media_tool_policy` / `canvas_daily_ops` 点名的工具；机制与判据形态不变 |
| `2026-12-13-gate-before-tool-only-design.md`（L1 门禁解耦） | **显式修订**：L1 把「摘 schema」从能力门禁里移除是对的，但遗留「还原时按当前集算」的不完整还原；本单 P3 修还原侧，不复活物理摘除 |
| `2026-12-11-delivery-execution-transaction-design.md` 等交付链规格 | **不变** |
| `2026-12-22-pi-upstream-version-upgrade-research-discussion.md`（版本裁决） | **不变**：本单零版本面改动 |
| `2026-11-16-c3-durable-migration-eval-design.md` | **不变**（本单 P2 只改 eval 侧装配入口，不涉 durable） |

## 4. 规范与判据

### 4.1 D1 死锁链与打断点（见 图 1）

**图 1 · 提示词预算死锁链与本单打断点**——左链是现状：规则逐字点名工具 ⇒「点名即须常驻」⇒ 常驻 schema 每轮进上下文 ⇒ L6 预算被规则文字占满 ⇒ 想加能力就得删规则 ⇒ 回到起点；右链是本单打断点：规则文字**下沉到工具定义**（`promptGuidelines` 走 `registered` 全集、不占 L6）⇒ L6 余量回升 ⇒ 新能力有地方放；**常驻集本单不动** ⇒ 弱模型遵从度零变化。
```mermaid
flowchart LR
  subgraph now["现状 · 死锁"]
    A1["规则逐字点名工具<br/>media_tool_policy 1170 字符"] --> A2["tiering 铁律<br/>点名即须常驻"]
    A2 --> A3["常驻 44/66<br/>schema 每轮进上下文"]
    A3 --> A4["L6 预算 3198/3200<br/>余量仅 2 字符"]
    A4 --> A5["加能力必须先删规则"]
    A5 --> A1
  end
  subgraph after["本单 · 打断"]
    B1["规则文字下沉到<br/>工具 promptGuidelines"] --> B2["L6 余量回升<br/>目标 ≤2700"]
    B2 --> B3["新能力有预算可用"]
    B1 --> B4["常驻集本单不动<br/>零行为变更"]
  end
  A4 --> B1
```

**关键纪律（本单最重要的一条）**：

> **Step 1（下沉）必须先于 Step 2（减点名）落地，且 Step 2 不在本单。**
> 若先减点名再下沉，会命中 0.0.29/0.0.30 的生产教训：弱模型无视引导直调延迟工具，
> 吃 vendor 硬编码的 `Tool X is unavailable` 且无恢复路径（`drive/tools.ts:686`）。
> 本单只做「文字搬家」，工具的常驻/延迟归属**一个都不动** ⇒ 该风险面为零。

**P1 的等量置换判据**（沿用 B-3 §4 验收锚②③）：

1. 迁移后的 registry 静态段字符数**下降**，且下降量 ≥ 迁移走的文字量（工具 `description` 字段不计入 L6）。
2. **逐字对账**：迁入 `promptGuidelines` 的文本与从 registry 删掉的文本**逐字相等**（含标点）。
   判据落在**真实生产路径**上：渲染后的 `<tool_guidelines>` 段必须含该文本。
3. 变异自检：把迁入的文本改一个字 ⇒ 对账断言 RED。

### 4.2 prompt 单一真相（见 图 2）

**图 2 · prompt 单一真相装配链**——现状是**两份独立装配**（生产走 `PiPromptAssembler.assembleStatic`，eval 走 `loadStaticPromptForEval` + 自带 `PLAN_CONVENTION_TAIL` 副本）⇒ 两份必然漂移（生产已删 ⟦plan⟧ 教学段、eval 仍在注入）；本单把两者收敛到**同一个导出函数**，eval 只多传一个「无尾部」参数 ⇒ 结构上不可能再漂移。
```mermaid
flowchart TD
  subgraph before["现状 · 两份装配 ⇒ 必然漂移"]
    R1["prompt-registry/rules/*.md"] --> P1["生产 PiPromptAssembler<br/>assembleStatic"]
    R1 --> E1["eval loadStaticPromptForEval<br/>+ PLAN_CONVENTION_TAIL 副本"]
    E1 --> E2["eval 测的 prompt<br/>含生产已删的 ⟦plan⟧ 教学"]
  end
  subgraph after["本单 · 单一装配源"]
    R2["prompt-registry/rules/*.md"] --> F1["共享装配函数<br/>assembleStaticSegment"]
    F1 --> P2["生产调用"]
    F1 --> E3["eval 调用<br/>零尾部"]
    P2 --> P3["生产 prompt"]
    E3 --> E4["eval prompt"]
    P3 -.->|逐字节相等断言| E4
  end
```

**P2 判据**：

| # | 判据 | 落点 | 变异自检 |
|---|---|---|---|
| J1 | eval 与生产调用**同一个**装配函数（源码级：eval 不得自带任何 registry 文本常量） | `services/pi-runtime/src/eval/registry.ts` | 往 eval 塞一条 registry 文本 ⇒ J1 红 |
| J2 | eval 装配的静态段与生产装配的静态段**逐字符相等**（同 registryRoot + 同 groups） | 新增 `eval/registry.parity.test.ts` | 改生产一字符 ⇒ J2 红 |
| J3 | `PLAN_CONVENTION_TAIL` 常量**从代码库消失**（`grep` 全仓 0 命中） | 删除 `eval/registry.ts` 该常量 | 复活该常量 ⇒ J3 红 |
| J4 | eval 报告显式记录「与生产同源」而非「未覆盖装配层」的旧 caveat | `eval/runner.ts` coverageNote | — |

⚠️ **J1 的判定方式不能用「import 了生产 loader」充数**——现状 eval **已经** import 了生产 loader
（`eval/registry.ts:77` `loadProductionLoader`），漂移仍然发生。
⇒ **J1 必须判定「装配函数本身」是否共用**，而不是「是否读同一份磁盘」。
现状的 `extraTail` 是在**共享函数之外**追加的 ⇒ 这正是必须消灭的形态。

### 4.3 L1' 门禁自愈判据

> ⚠️ **核实结论（2026-12-23 回代码核实）：本节判据 K1–K3 已由既有实现与既有测试覆盖，本单不改门禁代码。**
>
> 初稿曾把「还原误用 current 作基线」判为**现存缺陷**。回代码核实后**该判断不成立**：
> - `services/pi-runtime/src/gate/toolset-overlay.ts` 已有 `computeRestored(base, activated)`
>   （注释明写「**不依赖 `narrowedRemoved` 记账**——这是本函数存在的全部理由」），
>   即 L0（`2026-12-12-gate-toolset-restore-rootfix-design.md`）**已把还原基线从 current 换成 base∪activated**；
> - `gate/plan-gate-wiring.ts:215` 的还原分支确实调 `computeRestore(current, computeRestored(baseNames, activatedNames))`
>   ⇒ 基线正确；
> - `gate/toolset-restore.test.ts` 已有 **13 条**判据覆盖该行为（含「二次窄化覆写记账后仍还原」、
>   「记账被清空（进程重启形态）仍还原」、「activated 为空 ⇒ 还原集 = base」、
>   「写盘后 vendor 裁掉写工具 ⇒ 打 state_mismatch」）。
>
> ⇒ **本单 P3 降级为「补一条不变量机检」**：把「还原后常驻工具一个不少」从**隐含在集成测试里**
> 提为**显式命名判据**，防止后续重构把基线换回 current。
> ⚠️ 这条纪律本身来自本仓教训：「防御性登记若与默认行为等价 ⇒ 它不是防线，是噪音」⇒
> 补判据必须**打在纯函数上**（`computeRestored` 的输出恒含 base），而不是重复已有集成测试。

**P3 判据（唯一）**：

| # | 判据 | 落点 | 变异自检 |
|---|---|---|---|
| K1 | `computeRestored(base, activated)` 的输出**恒含 base 的每一个元素**（纯函数判据，与 current 无关） | `gate/toolset-overlay.test.ts` 追加一条 | 把 `computeRestored` 改成 `computeRestore(current, [])` 形态 ⇒ K1 红 |

⚠️ **P3 不复活物理摘除**：L1（2026-12-13）已把「物理摘 schema」从能力门禁移除，这是对的；
本单**零门禁代码改动** ⇒ 默认路径行为**零变更**。

## 5. 架构与契约

### 5.1 文件级改动清单

| 文件 | 改动 | 状态 |
|---|---|---|
| `apps/server/src/agent/pi-runtime/prompt-registry.loader.ts` | 导出共享装配函数 `assembleStaticSegment(snapshot, groups)`（现有 `renderStatic` 的薄封装 + 单一入口） | 新增导出 |
| `apps/server/src/agent/pi-runtime/pi-prompt-assembler.service.ts` | `assembleStatic` 改为调用共享函数 | 改 |
| `services/pi-runtime/src/eval/registry.ts` | 删 `PLAN_CONVENTION_TAIL`；`loadStaticPromptForEval` 改调共享函数；`extraTail` 参数移除 | 改 |
| `services/pi-runtime/src/eval/runner.ts` | 不再传 `extraTail`；coverageNote 改写为「与生产同源」 | 改 |
| `services/pi-runtime/src/eval/registry.parity.test.ts` | 新增：J1–J3 判据 | 新增 |
| `services/pi-runtime/src/tools/canvas-write.ts` 等 | 迁入 `promptGuidelines`（逐字） | 改 |
| `prompt-registry/rules/media_tool_policy.md` 等 | 删同量文字 | 改 |
| `prompt-registry/MANIFEST.yaml` | `contentHash`/`version` 同步 | 改 |
| `apps/server/src/agent/pi-runtime/prompt-registry.fallback.ts` | 内嵌常量同步（P1 触及的规则） | 改 |
| `services/pi-runtime/src/gate/toolset-overlay.test.ts` | 追加 K1 不变量判据（**零门禁代码改动**） | 改 |
| `scripts/verify-tool-tiering.ts` | A1 判据扩展：点名来源增加 `promptGuidelines` | 改 |

### 5.2 L1' 门禁自愈状态机（见 图 3）

**图 3 · L1' 门禁自愈状态机**——常驻集是**不可变基线**；门禁进入时按「基线 − gated」临时收窄，退出时按「基线 ∪ 已激活」**整体还原**⇒ 常驻工具在任何一次门禁进出后都**必然齐全**；现状的残缺形态（右图下箭头）源于还原时误用「当前集」作基线。
```mermaid
flowchart TD
  S1["常驻集 = 基线<br/>ALWAYS_ON ∪ 已激活延迟工具"] --> S2["门禁 pending<br/>声明集 = 基线 − gated"]
  S2 --> S3["门禁 execute/keep/timeout<br/>还原 = 基线 ∪ 当前已激活"]
  S3 --> S4["常驻工具必然齐全<br/>无残缺声明集"]
  S2 -.->|现状缺陷| X1["还原误用 current 作基线"]
  X1 -.-> X2["常驻工具永久缺失<br/>恢复路径静默变窄"]
```

### 5.3 工具分层判据扩展（A1）

`scripts/verify-tool-tiering.ts` 的 A1 当前只扫 **registry 规则 + skills** 两个点名来源
（`verify-tool-tiering.ts:117-128`）⇒ **工具定义里的 `promptGuidelines` 是第三个点名来源，当前无人扫**。

**实测已存在三处漏网**（本单实测复现）：

```
LEAK: clone_voice    (services/pi-runtime/src/tools/voicestudio-mcp.ts)
LEAK: design_voice   (services/pi-runtime/src/tools/voicestudio-mcp.ts)
LEAK: transcribe     (services/pi-runtime/src/tools/voicestudio-mcp.ts)
```

三者在 `ALWAYS_ON_TOOL_NAMES` 之外（延迟集），却因 `renderToolGuidelinesBlock` 取
`registered` **全集**（`session-manager.ts:2836`）而把名字写进每轮 prompt
⇒ 模型看到 `- clone_voice: …` 却**拿不到它的 schema** ⇒ 与「延迟即不可达」红线**语义冲突**。

⚠️ **本单处置**：这三处**改判据不改行为**——A1 扩展后它们会红 ⇒ 必须处置。
处置方式 = **移出 `promptGuidelines` 并改写为不点名的能力描述**（下沉到 `summary`，
`summary` 只进 tool_search 目录不进每轮 prompt），从而保持「延迟集工具名不出现在常驻 prompt」。

## 6. 打样/主场景规格

### 6.1 主场景 A：预算回收（可机检）

1. 迁移前：`pnpm prompt:lint` ⇒ `core+writeTools+genTools` = **3198**，余量 **2**。
2. 迁移后：同一命令 ⇒ **≤ 2700**，余量 **≥ 500**，且**无 error**（L6 只在 >3200 时 error）。
3. `pnpm verify-tool-tiering` 绿（A1 扩展后仍绿 ⇒ 说明点名面没被破坏）。

### 6.2 主场景 B：prompt 单一真相（可机检）

1. `pnpm --filter @pi-lnk/pi-runtime test`（含新增 parity 测试）全绿。
2. J2 断言：eval 与生产静态段逐字符相等。
3. J3 断言：`PLAN_CONVENTION_TAIL` 全仓 0 命中。

### 6.3 主场景 C：门禁不变量（可机检）

1. K1 断言绿（`computeRestored` 输出恒含 base 每一元素）。
2. 既有 `gate/toolset-restore.test.ts` **13 条判据全绿**（本单零门禁代码改动 ⇒ 它们是回归基线）。

## 7. 数据与状态变更

- **无 schema 变更**、**无 migration**、**无新增数据字段**。
- `prompt-registry/MANIFEST.yaml` 的 `contentHash`（= `sha256(body.trimEnd())` 前 12 位）与 `version` 需同步。
- 工具 `promptGuidelines` 为**既有字段**（`tools/types.ts:108`），不新增字段。

## 8. 纯函数与算法（含单测要求）

| 函数 | 改动 | 单测 |
|---|---|---|
| `assembleStaticSegment(snapshot, groups)` | 新增共享入口 | parity 测试直接调用 |
| `loadStaticPromptForEval(options)` | 去 `extraTail` | parity 测试 |
| `renderToolGuidelinesBlock(tools)` | **不改**（仍取 `registered` 全集，静态渲染零缓存扰动） | 现有渲染测试保持绿 |
| `computeRestore(current, removed, baseline)` | 基线参数化 | 新增 K1–K3 |

## 9. 测试策略与验收标准

| # | 判据 | 命令 | 通过标准 |
|---|---|---|---|
| T1 | 提示词预算 | `npx tsx scripts/prompt-lint.ts` | 无 error；主组合 ≤2700 |
| T2 | 分层一致性 | `npx tsx scripts/verify-tool-tiering.ts` | 退出码 0 |
| T3 | prompt parity | `pnpm --filter @pi-lnk/pi-runtime test` | 全绿 |
| T4 | 类型面 | `pnpm --filter @lnkpi/server exec tsc --noEmit` + `pnpm --filter @pi-lnk/pi-runtime exec tsc --noEmit` | 退出码 0（vitest 只转译不类型检查，**不可替代**） |
| T5 | 规格配图 | `pnpm verify-spec-figures` | 退出码 0 |
| T6 | 变异自检 | 逐条改坏 ⇒ 对应判据 RED | ≥3 条（迁入文本改字 / 复活 PLAN_CONVENTION_TAIL / eval 侧重新追加尾部） |
| T7 | 声明 | `pnpm verify-claims` | 退出码 0 |

⚠️ **T4 的必要性**：`vitest` 只转译不类型检查（PR #1134 首跑 CI 红在 `packages/shared build` 的 TS2345，
本地 vitest 全绿）⇒ **「测试全绿」≠「可构建」**，提交前必须补 `tsc --noEmit`。

## 10. 风险

| 风险 | 等级 | 缓解 |
|---|---|---|
| **下沉后模型遵从度下降**（引导从规则段搬到工具段，位置变了） | 中 | 本单**只搬文字不改语义**（逐字迁移）+ 下沉目标限「工具专属条文」；行为影响由 D3 的 eval 闸门后续观测；本单工具常驻归属不动 ⇒ 最坏退化为「引导被忽略」，不产生「工具不可达」 |
| **弱模型不读 `<tool_guidelines>` 段** | 中 | 该段已上线近两月且 `todo_write`/`propose_plan` 两例生效（B-3 已落地）；本单扩面同机制 |
| **fallback 常量与磁盘规则失配**（L7 红） | 低 | `prompt-lint` L7 逐字符比对守此红线，同步改即可 |
| **A1 扩展后三处 voicestudio 泄漏变红** | 低 | 已在 §5.3 处置（移出 `promptGuidelines` → `summary`） |
| **门禁自愈改动误伤 L1 已验证行为** | 低 | 本单**零门禁代码改动**（P3 已降级为补一条不变量机检）；既有 13 条判据作为回归基线全绿 |

## 11. 后续包 / 路线图（登记，避免隐性范围）

| 包 | 内容 | 前置 |
|---|---|---|
| **D3-eval-CI** | 39 条 golden case 进 CI（需模型凭据 + 可部署 runtime ⇒ CI job 形态待定，见 review 报告 §2 D3②） | 本单 P2（先有同源，才谈「测的就是生产」） |
| **D1-Step2** | 规则改写为能力描述 + 常驻集收缩 ≤28 | 本单 P1 完成后**重新评估**弱模型遵从度 |
| **D2** | 确认卡 → 画布变更预览 + 执行后对账 | 独立立项 |
| **D4** | subagent 能力/模型分层 + 归属幂等 | 独立立项 |
| **D5** | durable 概念 backport（按数据触发逐刀） | 独立立项 |
| **D6** | codemode spike（先证伪自建嵌套入口成本） | 独立立项 |

## 12. 配图规范自检

- 图号连续：图 1、图 2、图 3（R2 ✅）；每张图有图注且图注说明「这张图说明了什么」（R3 ✅）；
- 每张图在正文被引用（§4.1/§4.2/§5.2 各引用一次）（R4 ✅）；
- §0 配图索引齐全且列出全部图号（R5 ✅）；
- 全部为内嵌 Mermaid，首行为受支持图类型（R7 ✅）；
- 无附件引用（R6 不适用）。
- 本文档未声明配图豁免标记 ⇒ 参与校验。
