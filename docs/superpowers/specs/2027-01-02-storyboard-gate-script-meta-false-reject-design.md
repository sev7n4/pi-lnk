# 分镜写入硬门误拒：剧本元信息行被当台词（`片长`）+ 单元格未转义 `|` 列错位

- 日期：2027-01-02
- 状态：已实施
- 触发来源：s3 普通用户复测（`cmydu8y2t013soi01lhzkrmc6`，EP01 剧本冻结后要求「出 EP01 分镜表」）

## 1. 现象（s3 生产实测）

agent 依 `drama-storyboard` skill 写好 7 镜 11 列表，**连续 6 次 `upsert_media_node` 被硬门 400 拒收**，分镜表无法落库（最终只能输出受阻报告并停住）。拒收原文（每轮完全相同，直到 agent 放弃）：

```
1. 第 9 行「连续性锚点」缺少光线状态（如 冷白顶光 / 暖橙侧光 / 灯微闪）
2. 台词未逐字进入 Audio 列（缺失 / 被改写 / 被省略号截断）片长：「60–90 秒 | 字数：约 180 字 | 情绪目标：冲突锚定 → 绝境揭穿 → 首集钩子」
3. 剧本 7 句台词仅 6 句逐字进入 Audio 列
```

EP01 剧本节点（冻结定稿）顶部含元信息行：

```
**片长**：60–90 秒 | **字数**：约 180 字 | **情绪目标**：冲突锚定 → 绝境揭穿 → 首集钩子
```

## 2. 根因

1. **D9（死锁）**：`extractScriptDialogues`（`packages/shared/src/storyboardFidelityContract.ts`）把 `speaker：body` 行当台词，`isMetaSpeaker` 的黑名单 `NON_SPEAKER_TOKENS` 有 `时长`/`字数`/`情绪`/`目标`，**缺 `片长`** ⇒ 元信息行被当作第 7 句台词，要求其逐字进 Audio。agent 怎么写都不对（也不该写）⇒ 硬门必拒 ⇒ 该剧本永远出不了分镜表。
2. **D10（误导诊断）**：V01 行 Audio 单元格含未转义 `|`（agent 从元信息行复制的 `|`），`splitRow` 后行被切成 12+ 列；`parseStoryboardRows` 对多列行仍按表头顺序 `byName[h]=cells[idx]` ⇒ 从「Audio」之后全部错位，`连续性锚点` 取到错位文本 ⇒ 误报「缺少光线状态」，把格式问题伪装成内容问题。

## 3. 修法（最小、仅 shared）

1. `NON_SPEAKER_TOKENS` 增 `片长`（复用既有 `isMetaSpeaker`：精确命中/前缀/根词三层判定）。
2. `StoryboardRowView` 增可选 `columnMismatch`（`parseStoryboardRows` 在 `cells.length ≠ header.length` 时写入）；`validateStoryboardFidelity` 对该行报
   `第 N 行表格列数 M ≠ 表头 11 列（单元格内含未转义 | 会把列切错位；改用全角｜或分号）`
   并跳过该行逐列工艺判定（不再产出「缺光线状态」误导）。

## 4. 判据与测试映射

| 判据 | 测试（`packages/shared/src/storyboardFidelityContract.test.ts`） |
|---|---|
| 元信息行 `片长：… | 字数：… | 情绪目标：…` 不算台词 | 新用例（s3 同型片段）+ `SCRIPT_FORMATS` 增贴真实片长行（原 5 台词期望不变） |
| 未转义 `|` ⇒ 列数错误而非「缺光线状态」 | 新用例（断言含 `列数 N ≠ 表头 11 列` 且不含 `缺少光线状态`） |
| 全角 `｜` 正常内容不受影响（防过宽） | 新用例（guard） |
| 既有 17 cases | 同文件全量 20/20 绿 |

变异自检：①去掉 `片长` ⇒ 2 红（新用例 + 原格式用例）；②`columnMismatch` 判定短路 ⇒ 1 红（列数用例）；恢复后 20/20 绿。

## 5. 吃满上游（第一原则）

- 等价物检索：`isMetaSpeaker` / `NON_SPEAKER_TOKENS`（既有）、`StoryboardRowView`（既有）直接扩展；无新造校验器/字段表。
- 接线优先：server 写路径硬门 `assertStoryboardContentGate`、S5 机检均调 `validateStoryboardFidelity`，本次零改动即生效。
- 禁造数：不读 prompt、不猜模型意图；判据全部落在确定性文本字段。

## 6. 回滚

单 commit revert（两处 shared 代码 + 测试）；无 DB migration、无协议/接口变更。
