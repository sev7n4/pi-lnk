# 视频成片意图 → 时间线路径路由强化（行为路由立项）

日期：2026-12-09
状态：设计（待实施）
证据源：`docs/ops/2026-12-08-drama-ux-probe-wave3.md` §行为路由问题

## 0. 配图索引

- 图 1：用户意图 → 两个 skill 的路由分支（现状 vs 目标）

## 1. 问题（用户场景）

用户说「把这两个镜头剪成一条成片连着播」，期望拿到**一条**连贯成片。
生产实测（`video-timeline-editing` 已 `load_skill` 的 5 轮中 3 轮）：模型仍走「建两个独立视频节点」路线，不调 `video_timeline_create` ⇒ 交付形态错误（两段视频，不是一条连播成片）。

## 2. 根因（回代码核实的三处）

| # | 事实 | 位置 |
|---|---|---|
| R1 | `video-timeline-editing` 已描述「拼成成片」，但缺**用户口语入口词**（剪成一条/连着播/合成一个视频），且没有「命中即必须建草稿」的硬路由 | `skills/video-timeline-editing/SKILL.md` |
| R2 | `drama-motion-video` 明写「成片剪辑/合成/发布不在本 skill 范围」，且 description 头部入口词是「做一段短剧镜头/交付一段视频」——用户说「剪成一条」时不命中任何 skill 的强入口，**默认落到单镜生成** | `skills/drama-motion-video/SKILL.md` |
| R3 | 工具 `video_timeline_create` 为常驻、按名可直呼（非延迟集）⇒ 平台层无需改动，纯粹是 skill 文案路由强度问题 | `services/pi-runtime/src/tools/tiering.ts` |

**判定**：不是包络缺陷（#1082 已修且复测 PASS），不是平台缺陷。修法 = 纯 skill 文案，零平台代码、零 DB、零 migration。

见 图 1——用户口语「剪成一条连播」在现状下落入单镜生成（两段视频），目标应是命中时间线 skill 建一条草稿。

```mermaid
flowchart TD
    U["用户：把两个镜头剪成一条连着播"] --> S{"skill 入口词命中"}
    S -->|"现状：无强入口词"| M["drama-motion-video 单镜生成"]
    M --> BAD["两个独立视频节点（交付形态错）"]
    S -->|"目标：补口语入口词"| T["video-timeline-editing 硬路由"]
    T --> D["video_timeline_create 建一条草稿"]
    D --> GOOD["一条连播成片"]
```

*图 1 · 用户成片意图的路由分支：现状落入单镜生成、目标命中时间线草稿，差异在 skill 入口词与硬约束*

## 3. 目标与判据

### 3.1 目标
技能描述与正文让「剪成一条/连着播/合成一个视频/拼成一条成片」这类用户口语**稳定命中** `video-timeline-editing`，并强制走 `video_timeline_create` 建草稿，而不是分别生成独立视频节点。

### 3.2 验收判据（可机械判定）
- **C1 入口词**：`video-timeline-editing/SKILL.md` 的 description 含「剪成一条」「连着播」「合成一个视频」中至少 2 个（regex 计数）。
- **C2 硬路由**：正文含**整句**「用户说「剪成一条 / 连着播 / 合成一个视频 / 拼成一条成片」时，**必须**先 `video_timeline_create` 建一条草稿」，且明确「不得分别生成独立视频节点代替」。⚠️ 判据须锚定该整句（含「**必须**」二字）——只用「正文含 `video_timeline_create` + 不得 + 独立视频节点」的松判据会假绿（标准流程段也含这些词，变异自检已抓到）。
- **C3 跨 skill 不打架**：`drama-motion-video` 的「成片剪辑不在范围」段补一行**指向** `video-timeline-editing`（不是删掉原边界），避免两个 skill 对同一意图都声称不负责导致落空。
- **C4 门禁**：`verify-tool-tiering` A1 断言全绿（skill 正文不新增延迟集工具的直呼；`video_timeline_create` 是常驻工具，允许直呼）。
- **C5 变异自检**：逐一删除 C1/C2/C3 的关键句 ⇒ 对应判据须转红；恢复转绿。
- **C6 生产行为验证（上线后，CDP n≥3）**：用户口语「剪成一条/连着播」⇒ 服务端事件流出现 `video_timeline_create` 的 tool_result 且画布有 `vt_` 节点；判据同 X1 复测口径（未走到时间线路径 = N/A，不计入 PASS/FAIL 分母）。

## 4. 实施方案

仅改两个 skill 的 `SKILL.md`（纯文案）：
1. `skills/video-timeline-editing/SKILL.md`
   - description：补真实口语入口词 + 「先看本 skill」前置。
   - 「何时使用」：补一条「用户说把多个镜头/图片剪成一条、连着播 ⇒ 本 skill 的成片合成路径」。
   - 「硬约束」：新增首条——命中上述口语时**必须**先 `video_timeline_create` 建草稿，**不得**用分别生成多个独立视频节点代替（那是单镜生成路径，交付形态错误）。
   - 版本号 1.0.0 → 1.1.0，变更记录追加一行。
2. `skills/drama-motion-video/SKILL.md`
   - 「成片剪辑不在范围」段：补一句交叉指向「用户要剪成一条连播成片 ⇒ 转 `video-timeline-editing`，本 skill 只负责单镜素材」。
   - 版本号 0.7.0 → 0.7.1，变更记录追加一行。

**明确不做**：不改平台代码、不改工具 tiering、不改门禁脚本、不动 A/A-2 与一致性口径。

## 5. 风险与边界

- n=3 小样本，只回答这三条样本，不外推 100%；行为路由是模型行为，文案强化≠100% 保证，靠 C6 生产验证兜底。
- skill description 长度：现 `video-timeline-editing` 106 字、`drama-motion-video` 259 字，均远低于 1024 上限（wave3 取证确认），补入口词无超限风险。
- 不改 `drama-motion-video` 的「交付档长镜头多 beat」纪律——那与成片拼接是不同的交付形态，避免回归。

## 6. 交付与上线

1. 本 spec + plan 落盘 → commit
2. 实施两个 SKILL.md → commit
3. PR → CI 4/4 全绿（含 `Verify spec figures` / tiering 门禁）
4. squash 合并 → 盯两条部署流水线 → 生产取证（容器内 skill 文案 grep + `verify-tool-tiering` 绿）
5. C6 CDP 生产行为验证（与 #94 A/A-2 验证合并到同一轮 CDP 会话跑）
