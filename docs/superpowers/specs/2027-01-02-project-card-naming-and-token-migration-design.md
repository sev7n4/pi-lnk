# 项目卡片命名回改、创建时间承载与 design-tokens 迁移设计规格

状态：待评审（brainstorming 产出，2027-01-02；用户已拍板两项关键取舍）
前置：`docs/superpowers/specs/2027-01-01-project-title-and-cover-design.md`（已上线，PR #1241）、`docs/design/Design_system.md`、`apps/web/src/styles/design-tokens.css`
分支约定：实现走 feature 分支 `feat/project-card-naming-and-tokens` + PR + squash merge；合并/部署/生产取证需单独授权。

---

## 0. 配图索引（结构图内嵌 Mermaid）

本文档的图均为结构图，以 Mermaid 内嵌随文 diff，不落附件。

| 编号 | 形式 | 内容 | 位置 | 用途 |
|---|---|---|---|---|
| 图 1 | 内嵌 Mermaid | 项目标题派生与创建时间承载口径 | §5.1 | 验收「不再用创建时间命名」与「创建时间独立展示」两条口径 |
| 图 2 | 内嵌 Mermaid | 卡片信息架构去重与令牌消费链路 | §6.1 | 验收封面/信息栏职责分离与 design-tokens 迁移边界 |

---

## 1. 目标

1. **去掉创建时间作为命名**：新建与派生标题不再使用 `M月D日 HH:mm 新建` 时间锚点，项目名只反映用户命名或内容线索；空内容统一显示「未命名项目」。
2. **创建时间成为独立可追溯属性**：在卡片底部信息栏以紧凑绝对时间（UTC+8 `M月D日 HH:mm`）承载 `createdAt`，替换随修改漂移的 `relativeTime(updatedAt)`，零新增行、零遮挡、不写库。
3. **消除重复 UI 并迁移令牌**：移除封面上的重复标题角标，增强平台默认图 seed 墨点辨识度，把项目页相关组件全部收敛到 design-tokens 的 L2/L3 与 4px 网格。

## 2. 范围（含明确不做）

| 在范围内 | 明确不做 |
|---|---|
| shared 命名纯口径（`packages/shared/src/canvas/projectCard.ts`） | 不修改 `Session` 表结构、不写库回填存量标题 |
| server `create()` 与 `resolveProjectTitle`（只读派生） | 不改封面四层优先级（PR #1241 §6.2 维持） |
| `CanvasCoverFallback` 默认图构图与 `ProjectGrid`/`ProjectList` 信息栏 | 不改移动端壳层编排与长按多选交互契约 |
| `CanvasesPage` / `ProjectCardMenu` / `ProjectCoverPicker` 的令牌迁移 | 不改视频首帧自动生成与存量回填（规格 §12 P1 后续包） |
| 对应单测、静态契约与变异自检 | 不做全站令牌迁移（仅本页相关组件） |

## 3. 与既有规格的关系

- **显式修订** `2027-01-01-project-title-and-cover-design.md` §6.1：撤销「无内容源退回 `formatSystemProjectTitle(createdAt)` 时间锚点」与「`create()` 落 `M月D日 HH:mm 新建`」两条；改为落 `'未命名项目'`、派生链末端为 `'未命名项目'`。创建时间从「名字」移到「卡片元信息」（见 §5.1）。
- **显式修订** `2027-01-01-project-title-and-cover-design.md` §6.2 的「平台默认图 + 项目名/引文角标」展示细则：移除角标（`canvas-cover-fallback-caption`），平台默认图回归纯图 + 增强 seed 墨点纸纹；项目名由卡片信息栏唯一承载（见 §6.1）。
- **保持有效**：封面四层优先级、`pinnedCoverNodeId` 指针、`PATCH /agent/canvas/cover`、用户自定义封面入口、P1-C 治理面、两视图行为同构契约（§13.3）。

## 4. 第一原则：吃满上游、不重复造轮子

| 需求 | 等价物检索结论 | 处置 |
|---|---|---|
| 创建时间来源 | `ProjectCard.createdAt`（`useProjectWorkspace.ts:37`）与后端 `Session.createdAt` 均已存在 | **接线**，零新字段、零新端点 |
| 时间格式口径 | `@lnkpi/shared` 已有 `formatSystemProjectTitle`（固定 UTC+8） | **改造复用**为 `formatProjectCreatedAt`（同 UTC+8 偏移、去掉「新建」后缀），server/web 共用，禁止双端各写一份 |
| 默认图墨点 | `brandPattern(seed)` 已产出确定性几何数据，只不含颜色 | **消费侧调整呈现强度**，不改 `brandPattern`（其被 `avatarSlotContract.test.ts` 守卫） |
| 令牌 | `design-tokens.css` L2/L3 与 `--lnk-space-*`/`--lnk-radius-*`/`--lnk-shadow-*`/`--lnk-duration-*` 已齐备 | **全部消费既有令牌**，不新增 hex / rgba / L1 引用 |
| 图标 | 仓库无 `AppIcon` 注册表；`AppIconButton` 为 40px 圆钮不适合行内菜单 | 卡片菜单按钮内联单处 1.5px 线性三点 SVG（§2.11），尺寸走 `--lnk-icon-sm` |
| 相对时间 | `components/canvases/relativeTime.ts` 仍服务 hover 说明中的「最近修改」 | **保留但不占主视图**，不删除模块 |

## 5. 架构与契约

### 5.1 命名与创建时间口径

**图 1 · 项目标题派生与创建时间承载的两条独立链路**：标题链路只读派生、永不使用 `createdAt` 生成文字；创建时间链路直接消费已有 `createdAt` 字段，挂在卡片元信息位，两链路互不耦合。

```mermaid
flowchart TD
    A["Session 行"] --> B{"标题是哨兵？"}
    B -->|否：用户真实名| C["原样返回"]
    B -->|是：空串 / 未命名项目 / 未命名画布 / 旧时间锚点| D{"有 Story.title？"}
    D -->|是| E["Story.title"]
    D -->|否| F{"有首条用户消息？"}
    F -->|是| G["清洗并截前 24 码点 + …"]
    F -->|否| H["未命名项目"]
    A --> I["createdAt 字段"]
    I --> J["formatProjectCreatedAt UTC+8"]
    J --> K["卡片底部右侧元信息"]
    A --> L["updatedAt 字段"]
    L --> M["hover 说明：最近修改"]
```

契约要点（对应 图 1 的两条链路）：

- `formatProjectCreatedAt(createdAt: Date | string): string` 输出 `M月D日 HH:mm`（固定 UTC+8，非法输入返回 `''`）。
- `isUntitledProjectTitle(title, createdAt?)` **保留**对旧时间锚点 `M月D日 HH:mm 新建` 的识别（精确匹配自身 `createdAt` 才成立），仅用于存量兼容派生门控；**不再有函数生成该格式作为项目名**。
- `resolveProjectTitle(row, ctx)` 末端为 `'未命名项目'`；只读不写库。
- `create()` 无 title 时落 `'未命名项目'`；仍显式传 `createdAt: now`，与 `formatProjectCreatedAt` 同源。

### 5.2 服务端与共享契约

| 文件 | 变更 |
|---|---|
| `packages/shared/src/canvas/projectCard.ts` | 新增 `UNTITLED_PROJECT_TITLE = '未命名项目'`；新增 `formatProjectCreatedAt`；移除/废弃 `formatSystemProjectTitle` 作为项目名生成器的语义（若保留兼容别名须标记 deprecated，禁止新调用点） |
| `apps/server/src/canvas/canvas-title.ts` | `resolveProjectTitle` 末端改 `'未命名项目'`；移除 `formatSystemProjectTitle` 导入 |
| `apps/server/src/canvas/canvas.service.ts` / `apps/server/src/sessions/sessions.service.ts` | `create()` 默认 title 改 `'未命名项目'`；`list()` / `findAll()` / `formatOwnedSession()` 沿用 `resolveProjectTitle`，无需新字段 |

## 6. 主场景规格（PC 与移动）

### 6.1 卡片信息架构

**图 2 · 去重后的卡片职责划分与令牌消费链路**：封面只承载图（真实图或平台默认图），信息栏唯一承载标题、创建时间与菜单；所有颜色、间距、圆角、阴影、过渡均从 L2/L3 令牌取值。

```mermaid
flowchart LR
    subgraph 封面["封面区 aspect 4/3"]
        A["真实图片 coverUrl"] --> D["相对定位容器"]
        B["平台默认图 CanvasCoverFallback"] --> D
        B --> B1["seed 墨点纸纹增强"]
        B --> B2["内联 SVG 山形 + 紫圆"]
        B --> B3["居中墨字印章"]
    end
    subgraph 信息栏["信息栏 单行"]
        D --> E["项目名 唯一出处"]
        D --> F["createdAt 绝对时间"]
        D --> G["线性图标菜单按钮"]
    end
    H["design-tokens L2/L3"] --> B1
    H --> B2
    H --> B3
    H --> E
    H --> F
    H --> G
```

- **去重**（对应 图 2 的封面/信息栏职责分离）：`CanvasCoverFallback` 移除 `title`/`excerpt`/`compact` props 与 `canvas-cover-fallback-caption` 角标；`ProjectGrid`/`ProjectList` 不再向它传 `:title`。保留 `absolute inset-0 overflow-hidden bg-surface-sunken` 与 `data-testid="canvas-cover-fallback"` 防黑屏契约。
- **默认图构图**：印章恒居中；SVG 紫圆从右上 `(246,66)` 移至与印章不叠压的位置（如右下或缩小半径），消除圆方叠压；墨点纸纹消费侧将 `d.alpha` 与半径按固定系数放大（仍走 `rgb(var(--lnk-overlay-rgb) / …)`，不新增颜色字面量）。
- **创建时间**：`ProjectGrid` 与 `ProjectList` 底部右侧均显示 `formatProjectCreatedAt(p.createdAt)`，以 `text-xs text-fg-3` 呈现；容器加 `title` 原生说明「创建：YYYY-MM-DD HH:mm · 最近修改：<relativeTime>」，不改变可见布局。时间源必须是 `createdAt`，不得是 `updatedAt`。
- **菜单按钮**：`⋯` 字符换为 1.5px 线性三点 SVG（`--lnk-icon-sm`），按钮尺寸 `--lnk-control-sm`；hover 与 `focus-within` 均可见（键盘可达）。

### 6.2 design-tokens 迁移清单（本页相关组件）

| 违规形态 | 现状位置 | 迁移目标 |
|---|---|---|
| `px-2.5` (10px)、`py-1.5` (6px) | `CanvasesPage.vue`、`ProjectCardMenu.vue` | `px-2` / `px-3`、`py-2`（4px 网格） |
| `padding: 2px 6px`、`border: 0.5px` | `ProjectGrid.vue`、`ProjectList.vue` 的 `.project-rename-input` | `padding: var(--lnk-space-1) var(--lnk-space-2)`、`border: 1px solid var(--lnk-border-focus)` |
| `min-height: 210px`、`width/height: 22px` | `ProjectGrid.vue` 新建卡 | `208px`、`var(--lnk-icon-lg)` (24px) |
| `rounded-xl` / `rounded-2xl` / `rounded-lg` | 页面与卡片组件 | `var(--lnk-radius-lg)` / `var(--lnk-radius-xl)` / `var(--lnk-radius-md)`，保留测试锚点 `rounded-t-2xl` 时同步更新契约 |
| `shadow-lg` | `ProjectCardMenu.vue` | `var(--lnk-shadow-lg)` |
| 裸 `transition` | 页面与卡片组件 | `transition: background-color var(--lnk-duration-fast) var(--lnk-ease-standard)` 等 |
| `width/height: 40px` | `CanvasCoverFallback.vue` 印章 | `var(--lnk-control-md)` |

> 守卫：`apps/web/src/styles/design-token.test.ts`（92 条断言）与 `theme-usage.test.ts` 棘轮必须只减不增；任何新增 hex / rgba / L1 引用即判失败。

## 7. 数据与状态变更

- 零 schema 变更、零 migration、零写库；只改返回给前端的 `title` 派生结果与列表卡片渲染。
- 存量已落库的时间锚点标题在 `isUntitledProjectTitle` 下被识别为哨兵，自动派生内容名或显示「未命名项目」；不回写 `Session.title`，用户在此之后的重命名仍为终态。

## 8. 纯函数与算法（含单测要求）

| 判据 | 断言 |
|---|---|
| N-1 | `create()` 不传 title 落 `'未命名项目'`；`formatProjectCreatedAt` 固定 UTC+8 输出 `M月D日 HH:mm`，非法日期返 `''` |
| N-2 | 无 Story/无消息时 `resolveProjectTitle` 返回 `'未命名项目'`，永不返回 `… 新建` |
| N-3 | 旧时间锚点标题（精确匹配自身 `createdAt`）仍被 `isUntitledProjectTitle` 识别；用户真实名（含「项目 1」「test广告」「未命名画布pro」）不被覆盖 |
| N-4 | 有 Story.title 或首条用户消息时按既定链派生（24 码点截断 + `…`） |
| C-1 | `CanvasCoverFallback` 不含角标与 `title`/`excerpt`/`compact`；`ProjectGrid`/`ProjectList` 不传 `:title`；防黑屏契约保留 |
| C-2 | 默认图仍为内联 SVG，仅消费 L2/L3 令牌；印章居中、紫圆与印章不叠压；seed 墨点强度高于基线 |
| T-1 | 两视图底部右侧均消费 `formatProjectCreatedAt(p.createdAt)`，且不出现 `relativeTime(p.updatedAt)` 作为可见时间 |
| D-1 | 本页相关组件零 4px 网格违规、零新增 hex/rgba/L1；菜单按钮 `focus-within` 可见且使用线性 SVG |

**变异自检（每条至少 1 个，改回缺陷形态 ⇒ 目标判据必红）**：N-1（把 `create()` 改回时间锚点）、N-2（把派生末端改回时间锚点）、C-1（恢复角标与 `:title`）、T-1（把 `createdAt` 改回 `updatedAt`）、D-1（注入一处 `px-2.5` 或裸 hex）。

## 9. 文件级改动清单

- `packages/shared/src/canvas/projectCard.ts` + `.test.ts`
- `apps/server/src/canvas/canvas-title.ts` + `canvas.service.ts` + `sessions.service.ts` + 相应 `.test.ts`
- `apps/web/src/utils/displayCanvasTitle.ts`（移除时间锚点注释与语义）
- `apps/web/src/components/workflow/CanvasCoverFallback.vue` + `.test.ts`
- `apps/web/src/components/canvases/ProjectGrid.vue` / `ProjectList.vue` / `ProjectCardMenu.vue` / `ProjectCoverPicker.vue` + `ProjectGrid.test.ts`
- `apps/web/src/pages/CanvasesPage.vue`
- `docs/superpowers/specs/2027-01-01-project-title-and-cover-design.md`（§6.1/§6.2 修订指针）
- `docs/superpowers/plans/2027-01-02-project-card-naming-and-token-migration.md`（实施计划）

## 10. 测试策略与验收标准

1. `pnpm -r build`（含 `tsc --noEmit`）exit 0；vitest 用 `NODE_OPTIONS= ./node_modules/.bin/vitest` 跑 shared/server/web 定向文件；补 `design-token.test.ts` 与 `theme-usage.test.ts`。
2. `pnpm verify-spec-figures` 0 错误；`scripts/verify-pc-canvas-legacy-scope.py` 若因 `CanvasPage.vue` 外文件行数变化触发，按护栏核对 manifest。
3. 变异自检 5/5 精确转红并逐字节还原。
4. **目视验收**：PC 网格与移动行卡各截一张；确认无重复标题、默认图 seed 墨点可辨、印章与紫圆不叠压、创建时间稳定显示、浅色主题同步正常。

## 11. 风险

- **存量时间锚点混排**：保留 `isUntitledProjectTitle` 对旧时间锚点的识别可避免混排；若用户希望连存量名字也原样保留，则改为不识别，需另行拍板。
- **信息栏宽度**：220px 最小列宽下「长项目名 + `M月D日 HH:mm` + 菜单」需靠 `min-w-0 flex-1 truncate` 保证不换行；创建时间 `shrink-0`。
- **CI 行数护栏**：`CanvasCoverFallback.vue` 等文件若被 manifest 登记，改动后需精确同步对应字段，禁用 `--emit-manifest` 整体重算。

## 12. 后续包 / 路线图

- 视频生成成功自动抽首帧并写 `video.data.coverUrl`（经 `transactGovernedCanvasOps`）、存量 318 个 completed 视频后台回填（规格 §12 P1）。
- 上传本地图片作为项目封面；项目名批量采纳建议名 / 列表批量重命名。
- 全站其余组件的 design-tokens 4px 网格与线性图标收敛（本包仅限项目页相关组件）。

## 13. 配图规范自检

`pnpm verify-spec-figures --file docs/superpowers/specs/2027-01-02-project-card-naming-and-token-migration-design.md`：**1 篇在范围内，0 个错误，0 个警告**（R1–R8 全过；两图之间以正文隔开，图注归属无歧义）。
