# lnk π 设计系统 · Design System

> **方向**：墨流 Ink Flow — 中性承载结构，品牌色只做点睛
> **状态**：设计方向已定稿，令牌已落地为可执行文件；P0–P2c 已上线，P3 品牌 IP 层注解落地
> **令牌 SSOT**：`apps/web/src/styles/design-tokens.css`
> **CI 守卫**：`apps/web/src/styles/design-token.test.ts`（62 条断言；成对性/对比度/引用完整性/阶梯/品牌锚点/状态三件套/锚链阴影）
> **日期**：2026-10-10 · 输入基线 `docs/2026-10-09-frontend-ui-ux-audit.html`

---

## 0. 这份文档解决什么

2026-10-09 的诊断结论一句话：**问题不是"没设计"，而是"设计没被系统化地执行"**。

| 诊断发现 | 本文档对应解法 |
|---|---|
| 50.5% 组件零令牌，629 处硬编码颜色 | §2 完整墨阶 + §3 组件规范，让"没有灰可用"不再成立 |
| `--neo-text-muted` 深 3.60:1 / 浅 2.60:1 | §2.3 文字色一律实色 hex + 最差表面对比度守卫 |
| 深色 74 变量 / 浅色 60 变量，14 个未成对 | §2.1 三层架构，浅色只覆写 L2 且强制成对 |
| 13 个 token 被引用却未定义，整条声明静默失效 | 引用完整性守卫 |
| 只有颜色一维令牌，间距/圆角/层级/动效全是魔法数字 | §2.5–§2.10 六个新维度 |
| 主题只在 1/17 路由生效 | §6.1 应用级引导脚本 |

---

## 1. 设计方向选型

品牌关键词：**lnk π**（π 无限不循环 / 链接）、**超创**、**墨鱼 π**（墨 / 深海 / 触手连接）、**电光紫**（创造力·AI）、**电流青**（连线电流·能量流动）、**琥珀橙**（积分·能量值·氛围光）。

### 方向 A｜星尘 Stardust — 延续并强化现有深色毛玻璃

- **手法**：保留电光紫主导 + 毛玻璃层级，加深中性阶、补对比度、加间距/字号/层级令牌。
- **优势**：改动最小，约 70% 硬编码可原地替换；视觉延续性强。
- **劣势**：**不解决根因**。诊断里"浅色模式在 16/17 路由不存在"是结构缺陷，A 只是把深色做得更精致，浅色依旧是二等公民。且"紫色毛玻璃"是 2023–2024 年 AI 产品的通用皮肤，承载不了「墨鱼 π / π」的品牌独特性。
- **代价**：低（1–2 周），天花板低。

### 方向 B｜墨流 Ink Flow — 中性承载结构，品牌色只做点睛 ⭐ **推荐**

- **手法**：
  1. **墨阶承担 90% 结构** — 表面层级、文字、边框全部走中性，靠**明度差 + 排版**建立层次，而不是靠颜色。
  2. **电光紫收缩为 10% 点睛** — 只用于主 CTA、激活态、选中环、品牌标识。
  3. **电流青 / 琥珀橙各锁一个语义** — 青＝能量流动与连线，橙＝积分与消耗；两者**禁止挪作他用**。
  4. **双态对等** — 画布默认深色沉浸（图像/视频工作需要），周边页默认浅色高效（列表/表单/阅读）。
- **为什么是它**：直接命中诊断三大缺陷——
  - 对比度失败的根因是"用 rgba 白透明度当文字色"，墨阶是实色，天然达标（§2.3）；
  - 629 处硬编码的根因是"没有中性阶可依赖"，有完整墨阶后组件不必自己造灰；
  - 视觉层次弱的根因是"靠多给一点紫"，改由排版阶梯 + 表面明度承担。
- **代价**：工作量最大（≈3–4 周），需团队对齐"再定调"。
- **⚠️ 关键澄清**：B **不是换 Logo、不是换主色**。品牌紫保留为点睛色，现有渐变资产 `#6d5dfc → #8a5cf6 → #b45cf0` 不动。它改变的是**系统重心**：从"紫色毛玻璃"移到"中性墨阶"。

### 方向 C｜双源 Dual-Source — 光暗严格对等，机制优先

- **手法**：不做视觉再定调，先把主题提升为应用级关注点，两主题严格成对 + CI 守卫。
- **优势**：直接修 P0。
- **劣势**：**只解决机制不解决审美**；且没有中性阶时，成对覆写的工作量反而更大。
- **代价**：中（1–2 周）。

### 结论

**选 B。** 理由有二：

1. A 的天花板是"更好的 2023 AI 皮肤"，C 只是 B 的子集。
2. **C 的机制整改（主题全局化 + 成对守卫）本来就包含在 B 的落地路径里**——选 B 不会丢掉 C 的收益，反之则丢掉审美。

---

## 1.5 品牌 IP：墨鱼锚 Inkfish Anchor（原创 IP 释义 × 调性传递）

> **一句话**：π 无限不循环，墨鱼把无限游成海；腕足提锚，锚灯亮处，想象落定成图。
> 本章是「方向 B 墨流」的 IP 层注解——§2 的每一个令牌都应能在这张表里找到自己的出处。

### 1.5.1 「lnk π 超创」三段解

| 字段 | 释义 | 设计转译 |
|---|---|---|
| **lnk** | link，链接。墨鱼的十条腕足就是「lnk」的具象——同时向十个方向连接 | 每一条边框、连线、引用关系都是一次 lnk；描边体系（border/edge）是「连接」的语法 |
| **π** | 无限不循环：永远除不尽、每一位都不重复。**理性（数学常数）与浪漫（永不重复）共存于同一符号**——这正是「超越理性」的创造力的图腾 | display 字体只用于拉丁/数字/**π 符号**（§2.4）；加载 shimmer 相位逐帧偏移、永不重样（§2.9），「无限不循环」是动画参数不是口号 |
| **超创** | 超越性创造：不是把已有的事做好，而是产出尚不存在的东西 | 产品里唯一「无中生有」的时刻 = 生成。电光紫（创造力·AI）只服务这个时刻 |

### 1.5.2 墨鱼 π：五个可译的生物特征

IP 形象的原型是墨鱼（cuttlefish）。选它不是因为可爱，是因为它的每个特征都能**一对一翻译成设计机制**——IP 不是贴图，是系统的比喻：

| # | 生物特征 | 释义 | 落进设计的哪里 |
|---|---|---|---|
| 1 | **墨**（喷墨 / 拟态重写环境） | 墨是介质，「墨即画」——把空白重写成图，正是生成的形状 | 墨阶 `ink-0..1050` 承担 90% 结构；深色画布 = 沉浸深海 |
| 2 | **色素细胞**（每平方厘米百万级，瞬间换肤） | 同一只鱼，一秒一种皮肤 = **风格的无限显色** | 电光紫 ≤10% 点睛，只给「显色时刻」：生成、选中、品牌标识 |
| 3 | **喷射推进**（头足类最快的运动方式） | 极速 = 生成速度的体感 | 动效 `fast 150ms` + `accelerate` 出场；生成中的推进感 |
| 4 | **腕足并行**（8 腕 + 2 触腕） | 并行连接、多任务、多模态 | 画布节点连线、多任务并行的视觉语法 |
| 5 | **深海 + 拟态** | 沉浸与自适应：随环境变色而本体不变 | 双主题对等（§1 方向 B 第 4 条）：深色 = 深海沉浸，浅色 = 日光海面，**结构（墨阶）不随主题漂移** |

### 1.5.3 锚：三层寓意（IP 核心意象）

墨鱼腕足所提之锚，是这套 IP 的原创核心。它回答的问题是：**一个关于「无限」的品牌，为什么需要一个「定」的符号？**

1. **创造的定锚（发散 → 收敛）**。π 无限不循环，想象发散无边界；但「生成」这个动作的形状恰恰是：把无限可能锚定成一张确定的图。腕足向外张开（发散），锚向下一沉（落定）——**锚就是生成按钮**。
2. **信任的锚点（不确定中的确定）**。深海无光，AI 生成的不确定性（漂移、幻觉、失控）需要可信赖的锚。产品承诺：提示词定了就不漂移、风格可复现、消耗透明。UI 层面，锚的稳定性由**墨阶**兑现——90% 的结构不动如锚，界面越稳定，点睛色越可信。
3. **锚链 = 层级（elevation）**。锚链一节一节垂入深海，每一节都比上一节更深更沉。表面层级 `surface-canvas → sunken → base → raised` 就是锚链的四节，阴影五档 `shadow-xs..xl` 是放链的刻度——**抬升一级 = 放出一节锚链**（已在 §2.8 落地为变量，守卫锁「深色必须比浅色重」「档位单调加重」）。

### 1.5.4 锚灯：深海里的确定性信标

**航海实义**：锚灯（anchor light）是船停泊时点亮的全方位信号灯，向四周宣告「我已定泊，此处稳定」。嫁接到深海语境：无光深海里唯一的定点光。

⇒ **设计转译：电流青 = 锚灯**。它只作为**点状确定性信号**出现：

- 焦点环（把你的注意力锚定在这）；
- 成功态（已定泊）；
- 进行中/连线（能量在流动的位置）。

**硬规则：锚灯禁止大面积铺底。** 灯一旦变成海面，就失去信标的意义——这正是「青 = 唯一语义：能量流动/连线」的 IP 表述（§1 品牌关键词第 5 条）。

### 1.5.5 调性传递映射表（IP 元素 → 令牌/机制）

| IP 元素 | 寓意 | 承载令牌/机制 | 守卫 |
|---|---|---|---|
| 墨 | 创造介质 | 墨阶 `--lnk-ink-*` + 表面四层 | 棘轮 8 类只减 |
| 触手 | 连接 | 描边体系 `border-*` / `edge-*` | 成对性 |
| 色素细胞显色 | 风格切换的瞬间 | `--lnk-accent*`（≤10%）+ 品牌渐变（F-5 已落地：仅 hero 大面垫 `bg-dim/25` 消费） | 品牌锚点 describe |
| 锚链 | 层级深度 | `--lnk-shadow-xs..xl` + `shadow-lnk-*` 工具类 | 深色>浅色 / 单调加重 |
| 锚灯 | 确定性信标 | `--lnk-energy`（青）用于 focus/成功/进行中 | 单语义守卫 |
| π | 无限不循环 | display 字体 + shimmer 相位偏移动画 | reduced-motion 强制静止 |
| 喷射推进 | 极速 | `duration-fast` + `ease-accelerate` | 时长阶梯守卫 |
| 拟态/深海 | 双主题自适应 | `data-theme` 全局机制（P0 已上线） | 机制不变量 4 条 |

### 1.5.6 IP 应用硬规则

1. **墨鱼形象只出现在情感位**：空态、生成完成、错误安抚（如「墨鱼帮你看着呢」类微文案图标位）。**禁止进入关键操作路径**（按钮、表单、导航）——IP 是慰藉，不是路标。
2. **IP 插画与 UI 图标严格分区**：IP 插画允许填充和渐变；UI 图标一律 1.5px 线性（§2.11）。**IP 不下放为 icon**。
3. **π 符号只进 display 字体场景**（Logo、Hero、大数字），不进正文。
4. **文案不卖萌**（§4 语气已定）：IP 情感由形象与动效承载，文字保持专业克制——两条腿不能同时跳舞。
5. 品牌三锚点（紫/青/橙）语义互斥的规则不变（§2.2），本章只是给它们补上出处。

---

## 2. Design Tokens

### 2.1 架构：三层

| 层 | 前缀 | 职责 | 主题切换 | 举例 |
|---|---|---|---|---|
| **L1 原始层** | `--lnk-{色相}-{档位}` | 纯色板，按明度排序，不含语义 | 否，全主题共享 | `--lnk-ink-900`、`--lnk-purple-500` |
| **L2 语义层** | `--lnk-{类别}-{角色}` | 绑定用途 | **是，唯一切换层** | `--lnk-text-muted`、`--lnk-surface-base` |
| **L3 组件层** | `--lnk-{组件}-{部位}` | 组件私有契约，默认引用 L2 | 间接 | `--lnk-btn-primary-bg` |

**为什么必须三层**：现有 `--neo-*` 把 L1 和 L2 混在一起（`--neo-bg` 既是"中性 950"又是"页面底色"），导致浅色必须逐个覆写 60 个变量、漏了 18 个也没人发现。三层化后浅色**只覆写 L2**，L1 共用，漏覆写在数学上不可能。

**三条硬规则**：
1. 组件只允许消费 L2 / L3，**禁止直接引用 L1**。
2. 每个 L2 变量必须在深浅两块中**同名成对**。
3. **文字色一律实色 hex，禁止 rgba 透明度**——透明度文字的对比度随所在表面变化，单一令牌无法保证。

### 2.2 色板（L1）

**墨阶 Ink**——冷中性，承担 90% 结构。锚点沿用现有 `#131318`（深底）与 `#33414d`（浅色正文），保证迁移不跳色。

| 档位 | Hex | | 档位 | Hex |
|---|---|---|---|---|
| ink-0 | `#ffffff` | | ink-600 | `#5a6478` |
| ink-50 | `#f7f8fa` | | ink-700 | `#4a5364` |
| ink-100 | `#eef0f5` | | ink-800 | `#33414d` |
| ink-200 | `#e2e5ec` | | ink-900 | `#1f2430` |
| ink-300 | `#c9ced6` | | ink-950 | `#1a1a21` |
| ink-400 | `#9aa3b2` | | ink-1000 | `#131318` |
| ink-500 | `#7a8391` | | ink-1050 | `#0e0e12` |

**电光紫 Purple**（品牌主色）：50 `#f4f2ff` · 100 `#e6e1ff` · 200 `#cbc2ff` · 300 `#a89dff` · 400 `#8a7dff` · **500 `#6d5dfc` ★** · 600 `#5b4ce6` · 700 `#4a3bc4` · 800 `#3b2f9e` · 900 `#2f2578`

**电流青 Cyan**（唯一语义：能量流动/连线）：300 `#67e8f9` · **400 `#22d3ee` ★** · 500 `#06b6d4` · 600 `#0891b2` · 700 `#0c6377`

**琥珀橙 Amber**（唯一语义：积分/消耗）：300 `#fcd34d` · **400 `#fbbf24`** · **500 `#f59e0b` ★** · 600 `#d97706` · 700 `#b45309` · 800 `#8a5200`

**状态**：green 300/400/600/700/800 · red 300/400/600/700 · blue 300/400/600/700（完整值见 `design-tokens.css`）

**状态三件套（✅ 已落地）**：每个状态 = 实色文字（`--lnk-{v}`）+ alpha 底（`--lnk-{v}-bg`）+ alpha 描边（`--lnk-{v}-border`，深 0.38–0.42 / 浅 0.30–0.32）。bg/border 允许透明度（§2.3 硬规则只约束**文字**实色）；守卫锁三点：①bg alpha ∈ [0.06, 0.2]、border alpha ∈ [0.25, 0.5] 且 border > bg ②**状态实色文字压 `-bg` 与四表面合成的底，最差 ≥4.5:1**（新增 8 条合成对比度断言）③深浅成对。Tailwind 接线：`bg-success-bg` / `border-success-border` 等（DEFAULT 键不变，`bg-success` 原用法零回归）。存量落点：84 处内联 rgba 状态色逐批迁移至此（P2d）。

### 2.3 语义层对比度实测

**判据**：每个文字/前景色对它**可能落到的每一个表面**（canvas / sunken / base / raised）取**最差值**，要求 ≥ 4.5:1（WCAG AA）。

| Token | 深色值 | 深色最差 | 浅色值 | 浅色最差 |
|---|---|---|---|---|
| `text-primary` | `#f4f4f8` | **14.15** ✅ | `#1f2430` | **12.77** ✅ |
| `text-secondary` | `#b9bdc9` | **8.27** ✅ | `#4a5364` | **6.37** ✅ |
| `text-muted` | `#949aa8` | **5.50** ✅ | `#5a6478` | **4.90** ✅ |
| `accent-text` | `#a89dff` | **6.60** ✅ | `#4a3bc4` | **6.37** ✅ |
| `energy` | `#22d3ee` | **8.59** ✅ | `#0c6377` | **5.63** ✅ |
| `credit` | `#fbbf24` | **9.30** ✅ | `#8a5200` | **5.26** ✅ |
| `success` | `#4ade80` | **8.91** ✅ | `#166534` | **5.87** ✅ |
| `warning` | `#fbbf24` | **9.30** ✅ | `#8a5200` | **5.26** ✅ |
| `error` | `#f87171` | **5.61** ✅ | `#b3261e` | **5.38** ✅ |
| `info` | `#60a5fa` | **6.10** ✅ | `#1d4ed8` | **5.51** ✅ |
| 白字 / accent | — | **4.54** ✅ | — | **5.80** ✅ |
| 白字 / accent-hover | — | **5.80** ✅ | — | **7.74** ✅ |

> 对照：旧体系 `--neo-text-muted` 深 **3.60:1** / 浅 **2.60:1**，均不达标。新体系最差值 **4.90:1**。

**非文本对比度**（WCAG 1.4.11，焦点环/控件边框 ≥3:1）：深色 `border-focus` 最差 **4.77**、浅色 **4.77**；`error` 边框深 6.26 / 浅 6.54 — 全部 ✅。

**⚠️ 一个刻意的反直觉取舍**：深色主题下主色按钮 **hover 是变深**（`#6d5dfc → #5b4ce6`）而不是提亮。因为白字压在提亮的 `#8a7dff` 上只有 **3.25:1**（不达标），压在 `#5b4ce6` 上是 **5.80:1**。深色下"hover 变深"的**后退感用外发光 `--lnk-accent-glow` 补偿**，不是靠提亮。这条必须在实现时用真机确认视觉不"塌陷"。

### 2.4 字体

```css
--lnk-font-sans:    'Inter', 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', system-ui, sans-serif;
--lnk-font-display: 'Unbounded', 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', system-ui, sans-serif;
--lnk-font-mono:    'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
```

**中文产品必须西文/中文分开声明**。现状 `tailwind.config.js` 只写 `['Unbounded', 'system-ui', 'sans-serif']` —— Unbounded **没有 CJK 字形**，所有中文标题会静默回退，等于品牌展示字体在中文场景从未生效。

- `display` 只用于**拉丁字符、数字、π 符号**（Logo、大数字、Hero）；
- **中文标题靠字重与字距区分，不靠字族**；
- 正文一律 `sans`。

### 2.5 字号阶梯（Major Third 1.25，基准 14px）

工具型密集界面用 14px 基准，不用 16px。

| Token | 字号 / 行高 | 行高比 | 字重 | 用途 |
|---|---|---|---|---|
| `2xs` | 11 / 16 | 1.45 | 500 | 角标、纯数字徽标（**中文禁用**，见 §5 评审第 3 项） |
| `xs` | 12 / 18 | 1.50 | 400 | 辅助说明、时间戳 |
| `sm` | 13 / 20 | 1.54 | 400 | **正文基准** |
| `base` | 14 / 22 | 1.57 | 400 | 舒适正文、表单 |
| `md` | 16 / 24 | 1.50 | 500 | 小标题、强调 |
| `lg` | 18 / 26 | 1.44 | 600 | 面板标题 |
| `xl` | 20 / 28 | 1.40 | 600 | 区块标题 |
| `2xl` | 24 / 32 | 1.33 | 700 | 页面标题 |
| `3xl` | 30 / 38 | 1.27 | 700 | Hero |
| `4xl` | 36 / 44 | 1.22 | 700 | 展示 |
| `display-1/2/3` | 48/64 · 56/72 · 64/84 | 1.31–1.33 | 700 | **签名画面展示档**（首屏 / 个人页封面 / 分享页） |

**规则**：正文行高 ≥1.45，标题行高 ≤1.35（中文正文 1.5–1.6 最舒适，故 `sm/base` 取 1.54/1.57）。字重只取 400/500/600/700 四档。

**显示档不接 Major Third 阶梯**：`display-*` 是视觉锚点定档（48/56/64），不是 1.25 等比推导——签名画面的字号要按「首屏唯一主角」的视觉重量选，等比推到第 5 档会得到 56.25px 这种无意义精度。它仍受「标题行高 ≤1.35」约束（实测 1.29–1.33）。

### 2.6 间距（4px 基准网格）

`0 · 4 · 8 · 12 · 16 · 20 · 24 · 32 · 40 · 48 · 64 · 96`

**语义别名（组件只用别名）**：
`gap-inline` 8（图标与文字）· `gap-stack` 12（表单项间）· `pad-card` 16（卡片内边距，**下限**）· `pad-panel` 24 · `pad-section` 32（区块间距，**下限**）

> 现状 1,084 处裸 px，最常见的非网格值是 10px(272) / 11px(165) / 6px(117)。迁移时**10px 必须归到 8 或 12 二选一，不允许两者并存**。

### 2.7 圆角

`xs 3` · `sm 6` · `md 8` · `lg 12` · `xl 16` · `2xl 24` · `full 9999`

用法：标签 `xs` · 输入框/小控件 `sm` · 按钮/小卡片 `md` · 卡片/面板 `lg` · 弹窗 `xl` · 大面板 `2xl` · Pill/Avatar `full`

### 2.8 阴影（两主题各一套）—— ✅ 已落地为变量（IP：锚链）

| 档 | 深色 | 浅色 | 用途 |
|---|---|---|---|
| `xs` | `0 1px 2px rgba(0,0,0,.4)` | `0 1px 2px rgba(23,25,35,.06)` | 极小浮起 |
| `sm` | `0 2px 6px rgba(0,0,0,.42)` | `0 2px 6px rgba(23,25,35,.08)` | 卡片默认 |
| `md` | `0 8px 24px rgba(0,0,0,.46) + 0 2px 6px` | `0 8px 24px rgba(23,25,35,.12) + …` | 悬浮卡片、下拉 |
| `lg` | `0 18px 44px rgba(0,0,0,.5) + …` | `0 18px 44px rgba(23,25,35,.16) + …` | 抽屉 |
| `xl` | `0 28px 64px rgba(0,0,0,.56) + inset 高光` | `0 28px 64px rgba(23,25,35,.2) + inset 高光` | 模态 |

深色靠"更重的黑投影 + 内侧顶部高光"表达高度；浅色更柔更扩散。品牌按钮发光单独用 `--lnk-accent-glow`。

**IP 语义（§1.5.3 第 3 条）**：阴影五档 = 锚链五节。已落地为 `--lnk-shadow-xs..xl`（深浅成对），Tailwind 别名 `shadow-lnk-xs..xl`（新键，不覆盖默认阶梯）。守卫两条：①深色每档 alpha 必须 > 浅色（深海 vs 阳光海面——深色主题里投影是唯一深度线索，更重是功能不是风格）②深色五档单调不降（锚链越深越沉）。

**存量迁移落点**：67 处内联 `rgba(0,0,0,…)` box-shadow 中 22 处纯垂直投影已替换为 `var(--lnk-shadow-*)`（P2d，棘轮 `inline-rgba` 178→142）；其余为侧向/组合/媒体遮罩，保留清单见 §7.2。

### 2.9 动效

| 时长 | 值 | 用途 |
|---|---|---|
| `instant` | 100ms | 颜色/透明度微反馈 |
| `fast` | 150ms | hover / focus |
| `base` | 200ms | 展开/收起、位移 |
| `slow` | 320ms | 模态、抽屉转场 |
| `slower` | 500ms | 入场编排 |

| 缓动 | 曲线 |
|---|---|
| `standard` | `cubic-bezier(.2,0,.2,1)` 通用 |
| `decelerate` | `cubic-bezier(.16,1,.3,1)` 入场 |
| `accelerate` | `cubic-bezier(.4,0,1,1)` 出场 |
| `spring` | `cubic-bezier(.34,1.56,.64,1)` 弹性（慎用） |

**强制降级**（现状仅 8 处覆盖、16 个无限动画裸奔）：

```css
@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after {
    animation-duration: .01ms !important;
    animation-iteration-count: 1 !important;
    transition-duration: .01ms !important;
    scroll-behavior: auto !important;
  }
}
```

只动 `transform` / `opacity`，禁止动 `width/height/left/top/margin`（现状 8 处违规）。

### 2.10 断点

`sm 640 · md 768 · lg 1024 · xl 1280 · 2xl 1536`（mobile-first，min-width）

`--lnk-bp-mobile: 767px` 是**唯一允许的 max-width 断点**，仅限 JS 分支（对齐现有 `useAgentMobileLayout.ts` 的 767px），禁止在 CSS 里用。

### 2.11 图标风格

- **网格** 24×24，**线宽 1.5px**，圆头圆角（round cap / join），`stroke="currentColor"`，**无填充**。
- **尺寸档** 16 / 20 / 24 / 32。**线宽随尺寸等比换算**：16px→1.0、20px→1.25、24px→1.5、32px→2.0。
- **禁止用 emoji 当图标**（现状 12 处：`🖼 🎬 🎵 📝 📊 🗂 ⚡` 等）。emoji 各 OS 渲染不同、forced-colors 模式下会失真、无法用 `currentColor` 着色。
- **禁止内联重复 SVG**（现状 199 处，18 个文件重复同一个"关闭 X"）— 收敛为 `<AppIcon name="…" />`。

---

## 3. 基础组件规范

**通用状态契约**（所有交互组件必须实现全部 6 态）：

| 状态 | 视觉 | 技术契约 |
|---|---|---|
| default | 表面 `surface-base` + 边框 `border-default` | — |
| hover | 叠加 `hover-overlay` | `@media (hover: hover)` 内生效 |
| active | 叠加 `pressed-overlay` + `scale(.98)` | `:active:not(:disabled)` |
| focus-visible | **2px `border-focus` 外环 + 2px offset** | `:focus-visible`，**禁止 `outline:none` 而无替代** |
| disabled | 显式 `text-disabled` + 弱化表面 | `disabled` 属性 + `cursor:not-allowed`；**不用 opacity** |
| loading | 保留标签 + spinner，禁用交互 | `aria-busy="true"` + `role="status"` |

> **为什么 disabled 不用 opacity**：`opacity:.5` 会把文字对比度一起打下去（现状 `main.css:44` 就因此让禁用按钮低于阈值）。要用**显式禁用色**。

### 3.1 按钮 Button

| 尺寸 | 高 | 内边距(x) | 字号 | 圆角 |
|---|---|---|---|---|
| `sm` | 32 | 12 | 13 `sm` | `md` 8 |
| `md`（默认） | 40 | 16 | 14 `base` | `md` 8 |
| `lg` | 48 | 24 | 16 `md` | `lg` 12 |

| 变体 | 背景 | 文字 | 边框 | 用途 |
|---|---|---|---|---|
| `primary` | `accent` | `text-on-accent` | 无 | **每屏最多 1 个**主操作 |
| `secondary` | `surface-base` | `text-primary` | `border-default` 1px | 次级操作 |
| `ghost` | 透明 | `text-secondary` | 透明 | 工具栏、低强调 |
| `danger` | `error` | `text-on-accent` | 无 | 破坏性操作，需二次确认 |
| `link` | 透明 | `accent-text` | 无 | 内联跳转 |

- **图标按钮**：正方形，桌面 ≥32、**移动端 ≥44**；必须 `aria-label`（现状 127 个按钮仅靠 `title`，触屏与部分 AT 读不到）。
- **内部间距**：图标与文字 `gap-inline` 8。
- **A11y**：必须是真 `<button>`；`loading` 时 `aria-busy`；禁用时用 `disabled` 属性而非仅 `aria-disabled`。
- **禁止**：现状 7 个组件各写一份"白底黑字主按钮"（padding 3 种、圆角 2 种、字号 2 种、字重 2 种），统一走 `primary`。

### 3.2 输入框 Input

- 高 `md` 40 / `sm` 32；内边距 x=12、y=8；圆角 `sm` 6；背景 **`surface-sunken`**（比容器暗一档，形成"凹陷"感）；边框 1px `border-default`。
- **结构**：Label（上，13px `text-secondary`，间距 4）→ 控件 → 帮助文本（下，12px `text-muted`，间距 4）→ 错误文本。
- **focus**：边框转 `border-focus` + 2px 外环（`box-shadow: 0 0 0 2px`）。
- **error**：边框转 `error`，错误文本 `role="alert"` 并通过 `aria-describedby` 关联到输入控件。
- **placeholder**：`text-muted`（最差 4.90:1，达标）。**placeholder 不能替代 label**。
- **必填**：标记 `*` + `aria-label` 补"必填"，**不能只靠颜色和星号**（颜色单一信号对色盲不可辨）。
- 现状 20 处手写 `<input type="range">` + 5 套各写各的 CSS → 收敛为 `<AppSlider>`。

### 3.3 卡片 Card

- 圆角 `lg` 12；背景 `surface-base`；边框 1px `border-subtle`；内边距 **≥16 (`pad-card`)**；阴影 `sm`。
- 结构：`header`（标题 16px `md`/600 + 可选操作区）→ `body` → `footer`（右对齐操作）。
- **可交互卡片**：hover 阴影升到 `md` + `translateY(-2px)`；**整卡是 `<button>` 或 `<a>`，不是 div + @click**（现状 6 处纯 div 可点击，键盘完全不可达）。
- 卡片间距 `gap-stack` 12，区块间距 ≥`pad-section` 32。

### 3.4 弹窗 Modal / Dialog

- 遮罩 `scrim`；对话框背景 `surface-raised`；圆角 `xl` 16；内边距 24；层级 `z-modal`。
- 宽度：`sm` 400 / `md` 480 / `lg` 640 / `xl` 800；`max-height: 80vh` + 内部滚动。
- **A11y 契约（强制）**：
  1. 用原生 `<dialog>`，或 `role="dialog"` + `aria-modal="true"` + **焦点陷阱** + **关闭后焦点归还触发元素**；
  2. **Esc 关闭**（现状 5 个 dialog 和 10+ 浮层缺失）；
  3. `aria-labelledby` 指向标题。
- 底部操作区右对齐，**主操作在最右**；危险操作放最左并加确认。
- ⚠️ 现状 8 个 dialog 全是 div、0 个焦点陷阱，其中 6 个还标了 `aria-modal="true"` —— 告诉 AT"外界是惰性的"但 Tab 实际能跑进背景画布，**比不标更糟**。

### 3.5 导航 Navigation

**顶部导航**：高 64px（`--lnk-header-height`），`sticky top-0`，层级 `z-chrome`，背景 `surface-overlay` + 模糊，底边框 1px `border-subtle`。内容区 `max-width: 1280` 居中，左右留白 16（`sm` 24）。

**标签项**：高 40，内边距 x=16，圆角 `md`，字号 14；
- 默认 `text-secondary`；hover `hover-overlay` + `text-primary`；
- **激活态**：`selected-overlay` 背景 + `text-primary` + **`aria-current="page"`**（现状 AppHeader 只用 `bg-white/10 text-white` 表达，无 ARIA）。

**移动端**：`md` 以下隐藏横向标签，改用底部标签栏（高 56 + `env(safe-area-inset-bottom)`）或抽屉。**不能只靠隐藏**——现状 `<nav class="hidden … md:flex">` 在移动端直接消失，无任何替代入口。

### 3.6 表格 Table

- 表头：12px `xs` / 600 / `text-secondary`，背景 `surface-sunken`，`sticky`，底边框 1px `border-default`。
- 单元格：内边距 y=12 / x=16；行分隔线 1px `border-subtle`；hover 叠加 `hover-overlay`。
- **数字列**：`font-variant-numeric: tabular-nums` + 右对齐。
- 空态：内嵌 `<AppEmptyState>`，不渲染空表头。
- **响应式**：容器 `overflow-x: auto` + `aria-label`；`md` 以下**建议转卡片列表**（需产品确认，见 §5 第 7 项）。
- ⚠️ 现状 `UsageDayTable` 用 `min-w-[640px]` 硬撑，375px 屏必然横向溢出 + 无键盘可达的行操作。

### 3.7 标签 Tag / Badge

| 尺寸 | 高 | 内边距(x) | 字号 |
|---|---|---|---|
| `sm` | 20 | 8 | 11（仅数字/英文） |
| `md` | 24 | 8 | 12 |

- 形态：**状态标签**用 `radius-full`（Pill），**属性标签**用 `radius-xs` 3。
- 变体：`neutral` / `accent` / `success` / `warning` / `error` / `info`；配色 = 对应 `--lnk-{v}-bg` 底 + `--lnk-{v}` 字。
- **强制**：标签必须**始终带文字**，不能只用颜色圆点或图标（颜色单一信号）。

### 3.8 提示 Tooltip

- 延迟：进 200ms / 出 100ms；背景 `surface-raised`；圆角 `sm`；内边距 8×12；字号 12；阴影 `md`；层级 `z-popover`。
- **触发**：hover **和 focus 都要**（纯 hover 对键盘与触屏不可达）。
- **A11y**：`role="tooltip"` + `aria-describedby`；Esc 可关闭。
- **⚠️ 强制约束**：Tooltip **不能承载唯一的关键信息**——触屏用户永远看不到。
- 现状 274 处原生 `title=` 全部替换为 `<AppTooltip>`（原生 title：键盘不可达、触屏不可达、~1s 延迟、无法定制样式）。

### 3.9 补充：Spinner / EmptyState / Toast

诊断发现这三类各有 5 / 24 / 1 种手写实现，必须收敛：

- **Spinner**：统一一个组件，尺寸 14/20/28，颜色继承 `currentColor`，`aria-hidden="true"`，外层容器负责 `role="status"`。
- **EmptyState**：统一结构（图标 + 主文案 14px `text-primary` + 次文案 12px `text-muted` + 可选操作），**文案由调用方传入但句式统一**（见 §4）。
- **Toast**：层级 `z-toast`，容器 `role="status"` + `aria-live="polite"`（错误用 `assertive`），4–6s 自动消失，可手动关闭，**同屏最多 3 条**。现状 204 处 `ElMessage` 在无 role 的游离容器里，读屏用户完全收不到错误。

### 3.10 参考表面 Reference Surface（设置 / 偏好 / 弹层卡片面，2026-12-31）

**视觉基准**：`FontSizeSettingsPanel.vue`（字体大小设置面板，暗 / 亮双主题截图已拍板）。
**规格**：`docs/superpowers/specs/2026-12-31-settings-surface-reference-design.md`。
**原语**：`apps/web/src/components/ui/`（`AppCard` / `AppSwitch` / `AppSlider` / `AppPillButton` / `AppIconButton`）。
**守卫**：`apps/web/src/styles/reference-surface.test.ts`（S1–S8）。

| 维度 | 值 | 令牌 / 原语 |
|---|---|---|
| 表面 | `surface-canvas` 底 → 卡 `surface-base` + 1px `border-subtle`；嵌套气泡 `surface-sunken` | `AppCard` |
| 圆角 | 卡 20 · 气泡 14 · 胶囊 `radius-full` · 圆钮 50% | `--lnk-radius-card` / `--lnk-radius-bubble` |
| 密度 | 卡内边距 16（宽松 24）· 卡间 12–14 | `--lnk-card-pad` / `--lnk-card-gap` |
| 主操作 | pill `accent` 高 36 / 600 字重；单屏一个 | `AppPillButton` |
| 次操作 | pill `plain` 浅底（`--lnk-accent-subtle`）+ `--lnk-accent-border` 描边 + `--lnk-accent-text` 文字；`size="sm"` 高 24 对齐 `el-button size="small"` | `AppPillButton` |
| 图标钮 | 圆形 40，`surface-base` + `border-subtle` | `AppIconButton` |
| 开关 | 44×26 轨道 / 20 旋钮 / 3 内缩 / 18 行程；ON = `accent`（`tone="warning"` 用于注意力态）；命中热区 58×40（`::after inset:-7px`）；**全站唯一实现**（2027-01-01 起 S3 白名单清零） | `AppSwitch` |
| 滑槽 | 2px 轨道 / 2×8 刻度 / 24 圆**白实心拇指**（`--lnk-text-on-accent`）+ 成对描边 `--lnk-slider-thumb-border` + `shadow-sm` | `AppSlider` |

**适用面**：设置 / 偏好 / 弹层卡片面（先定型，本轮打样 = `SettingsPage` + `ProviderConfigDialog`）。
2027-01-01 收尾：设置/表单面剩余开关与滑槽（`AutoApprovePanel` / `VideoSettingsSelector` / `AudioVoiceSettingsSelector` / `SkillDiscoverPanel` / `StoriesPage`）已迁到原语；同日 P3 · B1 将最后 9 处画布工具滑槽（笔刷 / 播放进度 / 裁剪微调 / 网格与连线设置）也迁到 `AppSlider` ⇒ **全站滑槽唯一实现 = `AppSlider`（S4 白名单清零）**。
2027-01-01 拇指对比度修复：原 `surface-base` 填充与所在卡片完全同色（双主题均 1.00:1）⇒ ○ 融进背景，像刻度而非可拖动手柄；改为白实心 + 双主题成对描边（暗 `rgba(255,255,255,.28)`，亮 `rgba(23,25,35,.45)`）后，暗色拇指对卡 17.3:1、亮色描边合成 2.88:1 + `shadow-sm`，与 `AppSwitch` 恒白旋钮同族。因 S4 白名单已清零且零消费方覆写拇指样式，**改 `AppSlider` 一处即全站所有滑槽同步生效**。
2027-01-01 P3 · B3 收尾：设置/弹层面两处 `el-button type="primary"` 全部收敛到 `AppPillButton`——`ProviderConfigDialog` 渠道行「保存」→ `tone="plain" size="sm"`（次操作沿用既有 accent 令牌、零新颜色），`StoriesPage` 新建故事弹层「创建并进入画布」→ `tone="accent"`（单屏一个 accent 主操作）；S7 白名单清零。
2027-01-01 P3 · B2（B/C/D 类，用户拍板「先做 B、C、D」，A 类画布节点卡暂缓）：19 处卡片面 / 气泡面圆角字面量收敛到成对令牌——B 侧栏/抽屉内容卡（`AgentSideRail`、`MediaInspectorDrawer`）与 C 移动端发现卡（`DiscoverPane`）→ `var(--lnk-radius-card)`（20px），用户气泡 `.agent-bubble-user` 与 D 通知/下拉气泡面（`DockNoticeLayer`、`MultiSelectToolbar`、`RefineDock`、`RefineOutpaintDock`、`GuidePickerPopover`、`RefineToolRail`）→ `var(--lnk-radius-bubble)`（14px）；面板内小按钮/色块/输入框与 A 类 `.neo-node` 均保持现状。S5 字面量基线 255 → 236；新增 S8 逐选择器钉死 19 处接线。
其余页面按批次迁移（P3 单独立项）；**新代码一律消费原语与形状令牌**，禁止手写 `role="switch"` / `type="range"` / 新增圆角字面量（S3–S5 棘轮只减不增）。
⚠️ 本节形状值取代 §3.1 按钮表与 §3.3 卡片中的旧值**仅限上述适用面与已迁移的 B/C/D 类**；A 类画布节点卡及全站级替换尚未进行。

---

## 4. 文案规范

| 项 | 规范 |
|---|---|
| 语气 | 专业、克制、直接。第二人称"你"。不用感叹号堆砌，不用"亲爱的""小伙伴"。 |
| 按钮 | 动词开头，≤6 字：「生成」「保存草稿」「重新生成」；禁用"确定/取消"这种无信息量的组合，改为「删除文件 / 保留」。 |
| 错误 | **发生了什么 + 你能做什么**。「积分不足，生成已暂停。可充值后继续。」而不是「操作失败」。 |
| 空态 | **说明现状 + 给下一步**。「还没有生成记录，先创建一个分镜吧。」而不是「暂无数据」。 |
| 加载 | 统一「加载中…」（**用中文省略号 …**，现状 `…` 与 `...` 两种并存）。>2s 补充说明进度。 |
| 破坏性操作 | 明确说出后果：「删除后不可恢复，确定删除 3 个节点？」 |
| 术语 | 「生成」不写「创作/产出」；「画布」不写「画板」；「积分」不写「点数/余额」。 |

---

## 5. 严格评审（自查）

评审对象：本设计系统自身（§1–§4）。**评审方法**：每条给出可复现证据，不通过项标注阻断级别。

### 总判定：**有条件通过（Conditional Pass）**

11 项中 **9 项通过、2 项有条件通过**，另附 **1 项阻断**（既有代码缺陷，须先修）、**1 项自我修正**、**2 项待决**。
**阻断项修完即可进入 P0 实现。**

| # | 维度 | 判定 | 核心证据 |
|---|---|---|---|
| 1 | 视觉层次 | ✅ 通过 | 4 级表面（canvas→sunken→base→raised）+ 10 档字号 + 7 档圆角，层次由明度与排版承担 |
| 2 | 间距 | ✅ 通过 | 12 档全为 4 的倍数；变异实测（12px→13px）守卫转红 |
| 3 | 字体 | ⚠️ 有条件 | Latin/CJK 分离栈正确；**但 11px 对中文过挤** → 见 F-2 |
| 4 | 颜色 | ✅ 通过 | 38 条断言全绿，最差表面对比度 4.90:1（旧体系 2.60:1） |
| 5 | 组件一致性 | ✅ 通过 | 8 类组件统一变体/尺寸/状态命名；尺寸全部取自 `--lnk-control-*` |
| 6 | 状态 | ✅ 通过 | 6 态全覆盖；disabled 用显式色而非 opacity（修掉现状 `main.css:44` 缺陷） |
| 7 | 响应式 | ⚠️ 有条件 | 5 断点 + 3 档控件 + 44px 触控；**表格形态与移动端导航入口待决** → 见 F-3 |
| 8 | 可访问性 | ✅ 通过 | 焦点环非文本对比度 ≥4.77:1 已锁；组件 A11y 契约齐；**但发现既有守卫公式错误 → 见 F-1（阻断）** |
| 9 | 性能 | ✅ 通过 | 令牌层零运行时开销（纯 CSS 变量）；玻璃层数已在 §3 约束 |
| 10 | 文案 | ✅ 通过 | 语气/错误/空态/加载句式统一；已消除 `…` 与 `...` 并存 |
| 11 | 品牌一致性 | ✅ 通过 | 紫/青/橙三锚点保留；紫收缩为 ≤10% 点睛；墨阶承接结构 |

---

### F-1 🔴 阻断：**既有对比度守卫的亮度公式是错的**

**证据**：`apps/web/src/styles/palette-parity.test.ts:82`

```ts
return 0.2126 * ch[0]! + 0.7152 * ch[1]! + 0.2992 * ch[2]!
```

WCAG 2.1 sRGB 相对亮度的蓝通道系数是 **0.0722**，不是 0.2992（后者是 YCbCr / 模拟视频时代的系数）。

**实测偏差**（正确公式 vs 仓库公式）：

| 配色对 | 正确 | 仓库公式 | 偏差 |
|---|---|---|---|
| `#131318` / `#a89dff` | 7.88 | 11.46 | **+3.58** |
| `#131318` / `#f4f4f8` | 16.88 | 19.91 | **+3.03** |
| `#131318` / `#22d3ee` | 10.25 | 13.19 | +2.94 |
| `#eef0f5` / `#1d4ed8` | 5.88 | 3.61 | −2.27 |
| `#eef0f5` / `#b3261e` | 5.73 | 6.90 | +1.16 |

最大偏差 **3.58**，且**方向随含蓝量变化**（对含蓝高的色系统性偏高）。偏高的方向正是**假绿**：不达标的配色被判为达标。

**判定：阻断。** 这条测试目前是"锁对比度"的唯一机制，机制本身不可信 ⇒ 它给出的绿灯没有证据力。

**处置**：新守卫 `design-token.test.ts` 已内联正确实现并注释说明；修 `palette-parity.test.ts:82` 时需**同步复核其既有断言阈值**（改公式可能让原本假绿的断言转红，那是真信号，不是回归）。

---

### F-2 ⚠️ 自我修正：`2xs` 11px 不允许用于中文

**证据**：11px 字号下汉字笔画密度高，`line-height` 16px 时中文字面被压缩到约 9px 有效高度，远低于中文可读下限（12px）。

**修正**：`--lnk-text-2xs`(11px) 仅限**纯数字、拉丁字母、角标**；**中文场景最小 12px（`xs`）**。已在 §2.5 表格中标注"中文禁用"，组件实现时需在 `<AppTag size="sm">` 等处强制。

---

### F-3 ⚠️ 待决：两项需产品/实现决策，设计系统无法单方面定

1. **表格在 `md` 以下的形态**——横向滚动（保真但难用）vs 转卡片列表（好用但需重写交互）。当前规范取"容器滚动 + 标注建议转卡片"，需产品拍板。
2. **移动端导航入口**——现状 `<nav class="hidden md:flex">` 在移动端无替代。底部标签栏 vs 抽屉，涉及信息架构，需产品决策。

---

### F-4 已知边界（诚实声明，不算不通过）

1. **本评审只覆盖规范自身的一致性，不能证明实现一致。** 组件尚未实现，"规范很美、实现很乱"的风险依然存在 —— 这需要 §6 的 CI 守卫 + 视觉回归兜底。
2. **半透明玻璃表面上的文字未纳入静态对比度验证**。`surface-overlay` 是 rgba，其等效背景取决于背后的画布内容，静态不可判。已写入约束：**玻璃表面必须保证 backdrop 合成后明度不低于 `surface-raised`**。
3. **深色 hover 变深的视觉接受度**需要在真机上确认（§2.3）。这是为满足对比度做的刻意取舍，有代价。

---

### F-5 ✅ 已闭环：品牌渐变承载白字不达标

品牌渐变 `#6d5dfc → #8a5cf6 → #b45cf0` 两个主题同值。实测它承载白字的能力**沿渐变衰减**：

| 色标 | 白字对比度 | AA 4.5 |
|---|---|---|
| 起点 `#6d5dfc` | **4.54** | ✅ |
| 中段 `#8a5cf6` | **4.25** | ❌ |
| 终点 `#b45cf0` | **3.67** | ❌ |

**闭环路径（F-5 + P6，方案 B 的完整版）**：

- **F-5（PR #352）**：`.btn-primary` 改用实色 `var(--lnk-accent)`（白字压实色紫：深 4.77 / 浅 6.2，均过 AA）——按钮这类高频小字操作件不再压渐变；渐变资产**原样保留**（不动三色标），退为「英雄资产」令牌 `bg-brand-gradient`。
- **P6（本批）**：接入英雄资产的唯一合法消费方——hero 大面（CarouselBanner）：`bg-brand-gradient` + `bg-dim/25` 恒黑压层，白字（`text-fg-on`）对全渐变 ≥4.5（合成底最差 5.36:1）。**IP 语义归位**：显色时刻只给「创造发生」的大面情绪位，不给高频操作件。
- **守卫**：`design-token.test.ts` 品牌锚点段——三色标不许漂移 + 裸渐变白字 ≥3:1（防小字白标回潮）+ **hero 白字压 dim/25 合成底 ≥4.5**（压层强度与组件耦合，调整须同步）。

---

### 守卫有效性证据（变异实测）

"测试全绿"不等于"测试能证伪"。对本守卫做了 5 类变异，确认全部转红：

| 变异 | 注入的缺陷 | 结果 |
|---|---|---|
| 1 | 删掉浅色块 `--lnk-text-muted` | ✅ 成对性 + 对比度双杀（浅色回落到深色值） |
| 2 | 深色 `accent-hover` 改回提亮的 `#8a7dff` | ✅ 白字对比度 3.25:1 → 转红 |
| 3 | `--lnk-green-400` 改写成 `--lnk-green-typo`（未定义） | ✅ 引用完整性 + 对比度双杀 |
| 4 | 间距 `12px → 13px` | ✅ 脱网格检测 → 转红 |
| 5 | 标题行高 `38px → 46px`（行高比 1.53） | ✅ 行高规则 → 转红 |

每次变异后已还原并与备份逐字节校验，当前 `design-tokens.css` 为 38/38 全绿的干净状态。

---

## 6. 固化方案

### 6.1 落地顺序（P0）

1. **主题机制全局化**——`index.html` 内联引导脚本（含 `prefers-color-scheme` 兜底），把主题从"画布页模块副作用"提升为应用级关注点：

```html
<script>
(function(){
  var s = localStorage.getItem('lnk-theme');
  var t = (s === 'light' || s === 'dark') ? s
        : (matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark');
  document.documentElement.setAttribute('data-theme', t);
  document.documentElement.classList.toggle('dark', t === 'dark'); // Element Plus
})();
</script>
```

同时删除：`index.html:2` 的 `class="dark"`、`index.html:13` 的 `bg-[#141414] text-white`（utility 层压过 base 层 token）、`useCanvasTheme.ts` 的模块级副作用。

2. **替换 `neowow-tokens.css`** 为 `design-tokens.css`（约 60% 可 1:1 改名，其余因语义重构需手工映射，映射表见诊断报告 §3.7）。

   > ⚠️ 当前 `design-tokens.css` **尚未被 `main.css` import**，是有意为之：此刻 import 会多加载 12KB 零消费者 CSS。
   > 它由 `design-token.test.ts` 直接读文件守卫，**不会静默腐化**；真正的 import 在第 2 步随迁移一起做。
3. **清扫深色专用类**（240 处 `text-white`、77 处 `border-white/`、59 处 `bg-white/`、25 处 `bg-black`）。
4. ⚠️ **第 1 步与第 3 步必须同批发布**——主题一旦全局化，87 个含深色旁路的组件会**立刻**在浅色下暴露问题。单独上第 1 步等于把隐性 bug 变成显性事故。
5. **修 F-1**（`palette-parity.test.ts:82` 蓝通道系数）。

### 6.2 关于"是否写进 AGENTS.md"：**不建议写正文，建议在 AGENTS.md 留指针**

**理由**（依据本仓库自己已建立的约定）：

1. `AGENTS.md` 开篇即声明其定位是**入口规范**，只放"任何时候都要看得见"的内容（项目目标 / 角色边界 / 系统地图 / 影响面矩阵 / 完成定义），并要求"改动本文件时每条陈述都要回代码核实"。把 ~600 行 token 表塞进去会稀释入口规范的可读性。
2. 设计体系是**高频演进**资产（调色、加组件、改间距都会动）。放进 `AGENTS.md` 会让入口规范变成高改动文件，与"入口规范应当稳定"相冲突。
3. 仓库已有成功先例：`docs/agent/tool-capability-catalog.md` 的正文在 `docs/agent/`，`AGENTS.md` 只在「改工具分层」一节留指针；`palette-parity.test.ts` 用**测试**而不是文档自觉来锁一致性。设计体系应沿用同一模式。

**因此**：

- **正文**：`docs/design/Design_system.md`（本文件）—— 单一真相源
- **令牌**：`apps/web/src/styles/design-tokens.css` —— 可执行 SSOT
- **守卫**：`apps/web/src/styles/design-token.test.ts` —— CI 强制
- **指针**：`AGENTS.md` 的「规范体系结构」表新增一行（见 6.3）

这样既保证"后续开发能看见"，又不牺牲入口规范的稳定性，且**用测试而非自觉来保证遵循**。

### 6.3 追加的 CI 守卫（延续 `palette-parity.test.ts` 的好传统）

| 守卫 | 状态 | 作用 |
|---|---|---|
| 变量成对性 | ✅ 已实现 | 消灭"深色独占 / 浅色独占"整类问题 |
| 引用完整性 | ✅ 已实现 | 消灭"引用未定义导致整条声明静默失效" |
| 对比度（文本 + 非文本） | ✅ 已实现 | 杜绝再次引入 `--neo-text-muted` 这类值 |
| 间距/圆角/层级/时长/行高阶梯 | ✅ 已实现 | 防止魔法数字回潮 |
| 硬编码颜色计数门禁 | ⬜ 待建 | lint 禁止新增 hex / `text-white` / `bg-[#`，存量 629 处进 allowlist 逐批消化 |
| Tailwind 配置对齐 | ⬜ 待建 | 删除 `brand/electric/warm/surface` 死配置，语义色映射进 `tailwind.config.js`，加 `darkMode: ['class', "[data-theme='dark']"]` |
| 视觉回归 | ⬜ 待建 | 双主题各截基线，防 token 改动引发面貌漂移 |

---

## 7. P0 落地进度（2026-10-10 实施）

分支 `feat/web-design-system-p0`。**本轮只做「颜色」这条线**：主题机制 + 文字色清扫 + 令牌接线。
字号 / 圆角 / 阴影**故意不接 Tailwind**——见 §7.3。

### 7.1 已完成

| # | 事项 | 落地位置 | 证据 |
|---|---|---|---|
| 1 | **F-1 亮度公式修复** | `palette-parity.test.ts` 蓝通道 `0.2992` → `0.0722` | 新增 3 条「守卫自身」断言直接锁系数：纯蓝亮度必须 == 0.0722、黑白端点、`#777777` == 0.1845。变异实测（改回 0.2992）⇒ **3 条立即转红**，而既有 14 条断言两种公式下都通过 ⇒ 确认它是**潜伏**假绿风险，不是已爆雷 |
| 2 | **主题机制全局化** | `index.html` 内联同步引导脚本 | 优先级：localStorage > `prefers-color-scheme` > dark；同时切 `.dark` class 给 Element Plus |
| 3 | 删除模块级副作用 | `useCanvasTheme.ts` | 移除顶层 `applyTheme(theme.value)`；ref 初值改为**从 DOM 读回**，避免两个真相源 |
| 4 | 属性名统一为 `data-theme` | 6 处（旧 `data-canvas-theme`） | `neowow-tokens.css` / `neo-node.css` / `AgentSideRail.vue` / `palette-parity.test.ts` / `useCanvasTheme.ts` |
| 5 | **Tailwind 接线** | `tailwind.config.js` | `fg / fg-2 / fg-3 / surface-* / line-* / accent-* / energy / credit / success…` 全部指向 `var(--lnk-*)`；删除僵尸配置 `brand.*` `electric` `warm`（实测使用量 **0**）；`surface.*` 改为指向变量但**保持深色取值逐字节不变** |
| 6 | **`design-tokens.css` 正式 import** | `main.css` | 此前有意未 import（零消费者），现在 241 处语义类 + Tailwind 配置依赖它 |
| 7 | **清扫 `text-white`** | 58 个文件 / **241 处** | codemod 按透明度分档：`≥80 → text-fg`、`60–79 → text-fg-2`、`<60 → text-fg-3`；`.vue` 中 `text-white` 现为 **0** |
| 8 | **棘轮守卫** | `theme-usage.test.ts` + `theme-usage-baseline.json` | 8 类深色写法「只许减不许增」；4 条机制不变量（引导脚本、旧属性名、无模块级副作用、tokens 已 import）。变异实测：新增 1 处 `text-white` ⇒ 3 条转红 |
| 9 | **补 `neowow-tokens.css` 浅色缺口** | 10 个颜色变量 | 深色 65 个变量、浅色只覆写 51 个。剔除 8 个主题无关项（尺寸/模糊/圆角）后，**真正的颜色缺口是 10 个**：`accent` 系 5 个、`electric` 2 个、`warm` 2 个、`brand-gradient` 1 个。其中 `--neo-electric #22d3ee` 压白底仅 **1.7:1**（等于看不见）。已全部补上并引用 L1 色板；新增守卫「除白名单外不得有未覆写变量」，变异实测转红 |
| 10 | **发现并锁定 F-5** | `design-token.test.ts` | 品牌渐变承载白字末端仅 3.67:1（两主题同病）。属品牌资产，不改，只锁「不许跌破大字 AA 3:1」，取舍记入 §5 F-5 |

### 7.2 浅色主题清理进度（2026-10-10 更新：P0→P2c 已上线）

机制修好了、文字全清了。分批消化进度（棘轮基线，只能减不许增）：

| 批次 | 内容 | 状态 |
|---|---|---|
| P0 (#332) | 主题机制全局化 + `text-white` 241 处清零 + 令牌接线 | ✅ 上线 |
| P1 (#333) | ThemeToggle 全局入口（header + 画布共用） | ✅ 上线 |
| P2a (#335) | 44 处死值深灰底 → `surface-*` token（arbitrary-hex 83→39） | ✅ 上线 |
| P2b (#336) | 跨主题叠加通道色 `overlay` + 137 处 `white/` 工具类翻转（bg-white/ 58→0、border-white/ 77→0） | ✅ 上线 |
| P2c (#339) | 内联白叠层 81 处 → `rgb(var(--lnk-overlay-rgb) / A)`（inline-rgba 259→178） | ✅ 上线 |
| P2d | 状态色 16 处内联 → `var(--lnk-{v}[-bg/-border])` + **64 处 Tailwind 状态类**（red/amber/green/emerald/sky/yellow/orange 全档）→ `text-danger / bg-warning-bg / border-success-border` 等；22 处纯垂直黑 box-shadow → `var(--lnk-shadow-xs..xl)`（inline-rgba 178→142） | ✅ 本批 |
| P2e | **盲区补扫**：3 个 el-dialog 硬编码深底 `#1a1a1a`→`var(--lnk-surface-overlay)` + 标题白字→`var(--lnk-text-primary)`；ReplayPage 画布底 `#141414`→`var(--lnk-surface-canvas)`；on-accent 白字 3 处→`var(--lnk-text-on-accent)`；守卫新增第 9 类 `hardcoded-dark-bg`（基线 8，全为内容性保留） | ✅ 上线 |
| P4 | **状态 hover 档位**：新增 `--lnk-{v}-bg-hover` ×4×2 + `--lnk-{v}-border-hover` ×4×2，Tailwind 接 `bg-hover`/`border-hover` 键；6 处无效 `hover:bg-*-bg`（与底同值）→ `hover:bg-*-bg-hover`；守卫 +24 条（合成底亮度判定 + border-hover 加实 + hover 底 AA ≥4.5），总计 86 条 | ✅ 上线 |
| P5 | **border-hover 消费方接线**：AgentSideRail 只读警报按钮 ×2 + SceneComposerDockPanel 按钮 + EdgeScissorsOverlay 描边按钮（`hover:!border-danger-border` 升档）→ `hover:border-*-border-hover`，hover 信号完整（底+描边双通道）；**F-5 品牌评审材料**（`F5-brand-color-review.md`）：品牌蓝/紫 57 处全量分类（fallback 8 保 / 画布内容 5 保 / UI 交互 ~44 三方案待拍板） | ✅ 本批 |
| F-5 (#352) | **品牌蓝收编**：indigo `#6366f1/#818cf8` 39 处（Tailwind 默认蓝紫遗留）→ accent 令牌族（text-fg-accent / bg-accent[-subtle] / border-accent / shadow-glow；保 2 处画布连线 stroke）；`.btn-primary` 渐变→实色 `var(--lnk-accent)`（brand-blue 21→0 · 818cf8 18→2 · arbitrary-hex 39→3） | ✅ 上线 |
| P6 | **恒黑 dim 通道 + hero 渐变落地**：新增 `--lnk-dim-rgb: 0 0 0`（双主题同值，与 overlay 互补：overlay 管随主题翻转的 tint，dim 管恒黑压暗）+ Tailwind `dim` 键；CarouselBanner 死值渐变（`from-indigo-950/40 to-[#1a1a1a]`）→ `bg-brand-gradient` + `bg-dim/25` 压层 + `text-fg-on`（白字全渐变 ≥5.3:1）；4 处模态 dim（AgentAssetPicker/ForceChoiceDialog/ByokFallbackConfirmDialog/SliderCaptcha）`bg-black/N`→`bg-dim/N`；AgentSideRail 只读按钮 SCSS amber 6 处 → warning 三件套（含浅色 amber-100 文字不可读修复）；守卫 +1（hero 白字压 dim/25 合成底 ≥4.5），总计 87 条 | ✅ 本批 |

**P4 关键设计决策（AA 约束下的 hover 加深）**：纯 alpha 加深的可行空间被文字 AA 卡死——实测 dark error 只能 +0.009、light warning/error 只能 +0.014（均不可感知）。故分主题策略：**dark 用基色深化**（bg-hover = 600 色阶 @ 同 alpha 0.14，底更暗使文字对比度反升，AA 必过且可感知）；**light 用描边主导**（bg-hover = 组内 AA 允许的最大统一 alpha 0.11 + border-hover 0.3→0.45 承担主信号）。守卫据此用「合成底亮度 < bg」判定可感知性，而非 alpha 比较。

**当前棘轮基线**：`inline-rgba` 136（白文字 27 + 保留黑 40 + 内容/品牌彩 69）· `bg-black` 21（媒体角标 14 + 深底页 3 + LoginDialog/LoginVideoPanel/SharePage 全屏底，全刻意保留）· `arbitrary-hex` 3（注释 1 + 画布节点状态色 2）· `hardcoded-dark-bg` 8 · brand-blue 818cf8 2（画布连线）。

**P2d/P6 刻意保留项（不是漏扫）**：①黑阴影保留 40 处——`text-shadow`（媒体字 5）、`drop-shadow`（图标 4）、侧向投影 2、带 `inset` 底边线组合 2、带描边环组合 1、媒体遮罩黑底（lightbox/裁剪暗幕/crop 9999px 幕布 ~18）、`0 0 0 1px` 描边技巧 3、JS 返回值 1；②彩色内联 69 处（P6 审计裁定）——画布节点类型标记色（CanvasBottomLeftControls 九色分类、AgentNodeGraph 网格/选中环）、Refine 工具深蓝系（配套 #7cc0ff 文字，画布恒深底的子品牌）、媒体时间轴分类色（CompositionTimeline/DockPanel video/audio）、MediaInspectorDrawer 紫（媒体类型标记）、品牌紫光晕（AccountUserMenu/MembershipModal 压在渐变上）、暗色玻璃面（MediaPreviewOverlay/CanvasStatus 等，盖在媒体/画布上恒深）、DockNoticeLayer 冷黑描边影——均属**内容性/品牌性**色彩，主题翻转反而是错的；③~~hover 透明度阶梯依赖 alpha 分层的组~~ → 已由 **P4 状态 hover 档位**补齐（`hover:bg-*-bg-hover` + `hover:border-*-border-hover`）。

**两个刻意保留项（不是漏扫）**：①白文字 27 处——多带黑 text-shadow 覆盖在媒体/玻璃上，翻 overlay 在亮媒体失效，需按「元素背景是否令牌化」逐个审（§2.3 硬规则：文字永远实色）；②~~品牌蓝 39 处~~ → 已由 **F-5（#352）收编为 accent 令牌**。

### 7.3 为什么字号 / 圆角 / 阴影没接进 Tailwind

Tailwind 默认阶梯与令牌命名**不是一一对应**：

| 类名 | Tailwind 默认 | 令牌 | 若覆盖 |
|---|---|---|---|
| `text-sm` | 14px | 13px | 全站正文变小 |
| `text-base` | 16px | 14px | 全站基准变小 |
| `rounded-xl` | 12px | 16px | 全站圆角变大 |
| `shadow-lg` | 预设黑投影 | 令牌投影 | 全站阴影变化 |

这些是**视觉改版**，不是主题修复，无法靠"构建通过"验证。本轮只新增**不与默认键冲突**的语义别名
（`duration-fast` / `ease-standard` / `z-chrome` / `shadow-glow`），默认值一个没动。

---

## 附：变更记录

| 日期 | 变更 |
|---|---|
| 2026-10-10 | 定稿方向 B 墨流 Ink Flow；落地 `design-tokens.css` + `design-token.test.ts`（38 断言 / 5 类变异实测）；完成 §5 自查，标记 F-1 阻断、F-2 修正、F-3 待决 |
| 2026-10-10 | **P0 实施**（分支 `feat/web-design-system-p0`）：修 F-1 亮度公式 + 3 条自守断言；主题机制全局化（`index.html` 引导脚本）；属性统一为 `data-theme`；Tailwind 语义色接线并删僵尸配置；清扫 241 处 `text-white` → `text-fg/-2/-3`；新增棘轮守卫 `theme-usage.test.ts`（8 类计数 + 4 条机制不变量）。详见 §7 |
| 2026-10-10 | **P1–P2c 上线**：ThemeToggle 入口全局化(#333)；死值深灰底 44 处 → surface token(#335)；`overlay` 跨主题叠加通道色 + 137 处 `white/` 工具类翻转(#336)；内联白叠层 81 处 → `rgb(var(--lnk-overlay-rgb)/A)`，白文字 27 处刻意保留(#339)。详见 §7.2 |
| 2026-10-10 | **P3 品牌 IP 层**：新增 §1.5「墨鱼锚 Inkfish Anchor」（lnk/π/超创释义、墨鱼五特征、锚三层寓意、锚灯、调性传递映射表、IP 应用硬规则）；状态三件套补 `-border` 4×2 变量并接 Tailwind（DEFAULT 键不回归）；阴影接 Tailwind `shadow-lnk-*`；守卫 40 → 62 条（状态 alpha 域 + 状态文字合成对比度 8 条 + 锚链阴影 6 条）；§7.2 更新为批次进度表 |
| 2026-10-10 | **P2d 状态/阴影清扫**：内联状态色 16 处 → `var(--lnk-{v}*)` 三件套；Tailwind 状态类 64 处（106 次替换）→ `text-danger / bg-*-bg / border-*-border`；22 处纯垂直黑阴影 → `var(--lnk-shadow-*)`；棘轮 inline-rgba 178→142。保留清单与理由见 §7.2 |
| 2026-10-10 | **P2e 盲区补扫**：bg-black 25 处审计（模态 dim/媒体角标全保留）；白文字 27 处逐个审（on-accent 3 处升令牌，其余媒体/refine 体系保留）；发现并修复守卫盲区——3 个 el-dialog 硬编码深底+白标题双主题坏 → surface-overlay/text-primary；ReplayPage 画布底令牌化；守卫新增第 9 类 `hardcoded-dark-bg`（基线 8） |
| 2026-10-10 | **P4 状态 hover 档位**：新增 `--lnk-{v}-bg-hover`/`--lnk-{v}-border-hover` 各 4×2 主题；dark bg-hover 用 600 色阶基色深化（AA 下 alpha 空间 <0.01 不可感知的破局）、light 用最大统一 alpha 0.11 + border-hover 0.45 主导；Tailwind 接 `bg-hover`/`border-hover`；6 处无效 `hover:bg-*-bg` 修复；守卫 +24（合成底亮度可感知判定 / border-hover 加实 / hover 底 AA），总计 86 条 |
| 2026-10-10 | **P5 border-hover 接线 + F-5 评审材料**：4 处描边按钮/交互元素补 `hover:border-*-border-hover`（EdgeScissorsOverlay 顺带升档）；新增 `F5-brand-color-review.md` —— 品牌蓝/紫 57 处全量分类与三方案收编建议，**待拍板** |
| 2026-10-11 | **F-5 品牌蓝收编上线（#352）**：indigo 39→2（保画布连线）；`.btn-primary` 实色化；棘轮 brand-blue 21→0/18→2、arbitrary-hex 39→3；守卫 86 条 |
| 2026-10-11 | **P6 恒黑 dim 通道 + hero 渐变落地**：`--lnk-dim-rgb` 双主题通道 + Tailwind `dim` 键；CarouselBanner → `bg-brand-gradient` + `bg-dim/25` + `text-fg-on`（F-5 全闭环）；4 处模态 dim → `bg-dim/N`；AgentSideRail SCSS amber 6 处 → warning 三件套；彩色内联 75→69（内容性保留裁定落档 §7.2）；守卫 87 条 |
| 2026-10-20 | **签名画面令牌（主页 × 创作者页重建规格 P0）**：新增 `display-1/2/3` 显示档（48/64 · 56/72 · 64/84，不接 1.25 阶梯）+ `surface-signature` / `text-on-signature(-muted)` 深海墨底三件套（**主题不变式**，两主题同值 `#131318`）；守卫 head 白名单追加三档，新增「签名画面」describe（4 条对比度 + 1 条主题不变式），总计 92 条。规格见 `docs/superpowers/specs/2026-10-20-homepage-creator-signature-design.md` |
