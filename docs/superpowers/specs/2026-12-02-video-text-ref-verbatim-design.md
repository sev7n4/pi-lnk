# 视频 T 槽根治：撤销错误禁令 + 文本引用确定性送达设计规格

- **状态**：已立项，规格待复审（实施 / 合并 / 部署 / 生产取证需单独授权）
- **日期**：2026-12-02
- **来源**：P2 立项复审中被用户场景证伪——「剧本→分镜提示词 T1→分镜视频节点（T1+I1/I2/I3）」是主工作流，现行门禁却硬拒 T 槽
- **一句话**：撤销 #1047 基于**错误判据**立下的「T1 不进视频模型」禁令（门禁 + 三份 skill），把 T 槽语义定为「内容来源，生成时**确定性逐字并入最终提示词**」（复用既有 merge-refs 管线加 verbatim 策略，不走 LLM 归纳改写），并连带完成 P2 的拒回消息自助提示增强——同一文件、同一批消息模板、同一验收场景，合为一刀。

---

## 1. 三层取证（为什么不轻信原结论）

### 1.1 事实层：T 内容**一直有**送达管线，#1047 判据读漏了一层

视频生成的完整链路（origin/master `d1b7c979` 逐层核实）：

```
画布连线 → resolveCanonicalVideoRequest（refs 含 text: r.payload.text）
  → video-generation.orchestrator（toStudioRefs 透传 text 字段）
  → studio.startVideoGeneration
      ├─ resolveMergedPrompt(prompt, refs, 'video')        ← 【#1047 漏看的这层】
      │    └─ extractTextSources(refs) → mergeRefsToPrompt
      │         ├─ entries ≤1：跳过，原文直达
      │         ├─ entries ≥2 且有 key：LLM 归纳（video 专用 system prompt，
      │         │   「视频脚本专家…注明曾参考哪些 Tn…明确参考图角色」）
      │         └─ 无 key：fallbackConcat 确定性拼接（【refKey·label】全文）
      └─ buildVideoProviderOptions（媒体束只收 image/video/audio ← #1047 只看了这层）
  → buildEffectiveVideoPrompt(mergedText, built) → 送 provider
```

#1047 规格 §2 的立禁令依据原文：「`buildVideoReferenceBundle` 当前只消费 image/video/audio，text ref 不送达模型」——**只看了 provider 媒体束层，漏看了上游 prompt 合并层**，得出假结论后打了三层禁令补丁（contract 硬拒 + 3 份 skill 文档 + QC 检查项）。

### 1.2 语义层：就算走现有 merge，LLM 归纳也不该是权威内容的默认路径

`mergeRefsToPrompt` 在 entries≥2 时走 LLM 归纳（temperature 0.3，改写全文）。对「分镜提示词」这种**精心调校的权威内容**，归纳意味着：不可审计、不可复现、可能丢镜头细节。行业对照：

- **编码代理**（Claude Code / Codex / pi-mono）：文本上下文一律**确定性逐字 inline**（Read 工具原样返回进上下文），从不让中间模型改写用户内容——改写不可审计即不可信任。
- **视频生成产品**（Workbuddy VideoGen / 即梦 / 可灵 / Runway）：prompt 就是文本本身，不存在「文本参考不送达模型」的概念。
- 项目内先例：`merge-refs.ts` 的 `fallbackConcat`（`【refKey·label】\n全文` 拼接）已经是确定性 inline 的格式先例，且 `buildTextEntries` 把 local prompt 排在末尾——正好满足「T 在前、motion 在后」。

### 1.3 生产层：禁令已把主工作流扭曲，且从未被端到端验证过

生产 DB 取证（80 个最近会话）：文本节点 145 个、视频节点 93 个，**连了文本上游的视频节点只有 1 个**（且是脏测试数据，无生成记录）。即：视频路径的 text merge **在生产从未真正跑过**——12-01 禁令上线后 agent 全部被教成「把台词抄进 prompt 正文」，绕开了数据流。用户场景（分镜提示词节点 → 分镜视频节点连线 T1）正是该被恢复的官方工作流。

## 2. 目标（5 条，均可验收）

1. **T 槽合法**：对象引用段允许且鼓励写 T 槽行（如 `分镜提示词(T1)=内容来源`）；`videoPromptSlotContract` 删除 `textSlots` 硬拒分支，T 槽纳入 orphan/类型校验的统一判定（连线了才合法，与其他槽一致）。
2. **确定性送达**：视频 start 组装最终提示词时，text sources 以 verbatim 策略并入（格式沿用 `fallbackConcat`：【T1·label】全文，motion prompt 在后），**不经 LLM 归纳**；可审计、可复现（同一画布同一 prompt 必产出同一 effective prompt）。
3. **不伤既有路径**：image / audio / text 下游的 merge 行为零变化（LLM 归纳仍是它们的默认）；`buildVideoProviderOptions` / 媒体束 / 一致性块 / 模式判定零变化。
4. **门禁与文档一致**：`drama-motion-video` / `drama-storyboard` / `drama-qc-review` 三份 skill 的「T1 不进视频模型、必须抄进 prompt」全部改写为「T1=内容来源，生成时全文并入提示词；对象引用段须声明 T 槽职责」。
5. **消息自助提示（原 P2，并入本刀）**：`invalid_ref_slots` 拒回消息带 I/V/A/T 前缀枚举 + 节点实际绑定 refKey 清单（含 mediaType 标注）；T 槽在清单中标注「内容将随生成送达」。verdict/reason 判定零变化。

## 3. 等价物检索结论

| 候选资产 | 结论 | 本规格如何使用 |
|---|---|---|
| `packages/agent/src/refs/merge-refs.ts` 的 `fallbackConcat` + `MergeTextSource` | **强等价物** | verbatim 策略直接复用其拼接格式与数据结构，不新造格式 |
| `mergeRefsToPrompt` 的 `entries≤1 跳过`分支与 `mergeDegraded` 诊断区分（C2 教训） | 强等价物 | verbatim 返回新增 `mergedVerbatim:true` 字段，与 LLM 成功/降级三者可区分 |
| `buildTextEntries` 的 local-prompt-排末尾 | 强等价物 | 直接满足「T 在前、motion 在后」的拼接顺序 |
| `extractTextSources`（studio.service）/ `toStudioRefs`（agent）/ canonical `text: r.payload.text` | 数据链已在手 | 全链路 text 字段已贯通，零新增 IO |
| `mergeChatModel` 约束（视频模型绝不能发 chat/completions） | 必须遵守 | verbatim 策略天然绕开 chat 调用，约束自动满足 |
| `videoPromptSlotContract.ts`（P0/P1 已上线的结构门） | 强等价物 | 只删 textSlots fail 分支 + 扩消息，判定树其余不动 |
| provider 原生 text 参数（agnes/minimax 视频 API） | 不存在/不采用 | 媒体束本就不收 text；文本走 prompt 是唯一正确通道，无需新 wire |

## 4. 范围（含明确不做）

### 4.1 本刀交付

- `packages/agent/src/refs/merge-refs.ts`：`mergeRefsToPrompt` 入参加 `strategy?: 'verbatim' | 'merge'`（默认 `'merge'`，既有调用零变化）；verbatim 短路返回 `{ mergedText: fallbackConcat(entries), skippedMerge: false, mergeDegraded: false, mergedVerbatim: true }`。
- `apps/server/src/studio/studio.service.ts`：`resolveMergedPrompt` 透传 strategy；视频调用点（2202）传 `'verbatim'`。
- `packages/shared/src/videoPromptSlotContract.ts`：删 `textSlots` fail 分支；`invalid_ref_slots` / `missing_object_slot_section` 消息按目标 5 增强（`formatBoundRefs` + 前缀枚举）。
- 三份 skill 文档 T 槽表述改写；对应测试（contract / slot-gate / merge-refs / studio）同步。

### 4.2 明确不做

| 不做 | 依据 |
|---|---|
| 不改 `buildVideoReferenceBundle` / provider wire | 媒体束不收 text 是上游事实，不是缺陷 |
| 不改 image/audio/text 下游的 merge 默认行为 | LLM 归纳对风格类文本是合理默认；只有权威内容需要 verbatim |
| 不动 #1050 的 propose 短路 / start 分派 / epoch | 刚生产验证过，本刀不回改 |
| 不引入「用户可选归纳/逐字」的 UI 开关 | 先以确定性为唯一行为，出现真实多源冲突需求再立项 |
| 不做 T 槽长度预算硬门 | 视频模型 prompt 无预算面；超长属语义质量问题，由 QC skill 观察 |

## 5. 实施计划（TDD，依赖顺序）

1. 同步远端 master（`d1b7c979`，fetch 已验证可用），开 worktree `feat/video-text-ref-verbatim`。
2. **失败测试先行**：①merge-refs：strategy='verbatim' 返回拼接全文且 `mergedVerbatim:true`，默认参数行为不变；②studio 视频调用点传 verbatim（T1+local 两条目不走 LLM）；③contract：`(T1)` 不再触发 `invalid_ref_slots`，未绑定的 T 槽仍按 orphan 拒；④消息增强断言（原 P2 目标）；⑤既有 image 路径 merge 测试全绿（回归护栏）。
3. 实现：merge-refs strategy → studio 透传 → contract 删禁令+消息增强 → skill 文档。
4. 门禁：定向 vitest + `vue-tsc -b` + lint → PR → CI →（合并 / 部署 / 生产取证另授权）。
5. **生产取证判据（本刀特有）**：EP 会话建 text 节点（分镜提示词）→ 连线 T1+I1/I2/I3 → propose/confirm → 从落盘的最终提示词（generationRecord.prompt，实施时先核对该字段记录的是 merged 后内容还是原 prompt，若是后者以 provider 请求日志/节点 data 为准）断言：含 T1 全文段（`【T1·`前缀）+ motion 七段 + 对象引用段；T 槽不再出现任何拒回。

## 6. 风险与回滚

- merged prompt 变长（T 全文 inline）：视频模型 prompt 无预算硬面；Seedance/agnes 长度上限由现有 preflight 观测，超限报错属上游事实回传，可接受。
- skill 行为迁移期（agent 从「抄进 prompt」切到「连 T1」）：QC skill Gate 描述同步改写，门禁判定树保证一致性。
- 回滚：单 PR revert；verbatim 策略默认关闭即可回到现状（参数缺省 'merge'）。
