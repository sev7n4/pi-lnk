# Agnes Video 2.5 多图参考语义错配根治设计

> 基线：`master` @ `ba4787b0`（已合入 #1053 关键帧 aspect_ratio 止血修复）
> 生产取证：会话 `cmx6a6uws01x8o801z4wksnh2`，节点 `video-1796280898326-7`，
> 失败记录 `cmx7eennj09v7o8016pv6x4e8` / `cmx7ebsx909rjo8012ke28t6z`；
> 复测记录 `cmx7h5rv9000kpp01gkb9oukm`（#1053 上线后）。
> 结论口径：**生产实测** / **代码可证** / **上游官方文档可证**，严格区分。

## 1. 问题：止血修复之后仍存在的语义错配

#1053 已让 `agnes-video-2.5-flash` 的 `keyframe` 请求体不再携带 `aspect_ratio`，
生产复测记录 `cmx7h5rv9000kpp01gkb9oukm` 的落库证据：

```json
"nativeParams": { "mode": "keyframes", "image": ["<I1>", "<I2>"], "duration": 4, "resolution": "720p" },
"droppedFields": [{ "field": "aspectRatio", "reason": "not allowed in keyframe mode (output follows input image)" }],
"refWire": "agnes_keyframes",
"videoMode": "image_to_video",
"scenario": "S4"
```

这证明**参数错误已消失**，但**语义仍然错**：

1. 用户 prompt 是「对象引用段：角色形象(I1)=身份锚点、场景基底(I2)=定场」+「【参考图一致性】保持 @Image1 主体身份一致，不得被辅助参考覆盖」。
   `packages/agent/src/studio/video-refs.ts:inferVideoScenario()` 对 `images.length >= 2` 明确判为 **S4（多图参考）**。
2. 但 `packages/agent/src/studio/generation-adapter.ts` 的 agnes 分支对 `imageCount >= 2` 一律置
   `refWire='agnes_keyframes'`、`nativeParams.mode='keyframes'`；`packages/agent/src/tools/video-provider.ts`
   只取 `images[0]` 与 `images[images.length-1]` 作为 `first_frame` / `last_frame`。
   ⇒ 多图参考意图被映射成**首尾帧过渡**，中间参考图被静默忽略，画幅还被强制跟随首帧。
3. Agnes Video 2.5 Flash 原生 `reference` 模式支持最多 5 张图片并允许 `aspect_ratio`
   （官方文档可证；本项目 provider 已有 `isAgnesVideo25FlashModel ? 5 : images.length` 的切片实现），
   即上游能力从未被产品化暴露给用户。

**一句话**：#1053 治好了「400」，但把「多图参考」继续塞进「首尾帧」通道，属于能力建模与模式路由的根因缺陷。

## 2. 根因链（代码可证）

| 层 | 现状 | 缺陷 |
|---|---|---|
| 场景识别 | `inferVideoScenario(bundle, videoMode)`：`images>=2 → S4`，`first_last_frame && images==2 → S5` | S4/S5 已区分，但下游没有消费 S4 语义 |
| 能力声明 | `resolveVideoModelCapabilities()`：`supportsReferenceToVideo = isOfficialH3 && maxVideoRefs>0`；`supportsFirstLastFrame = isSeedance||fal||isOfficialH3` | agnes 2.5 两项皆 false；UI 不显示「参考生成」与「关键帧过渡」入口，用户无法表达意图 |
| Profile | agnes family 统一 `refWire='agnes_single_image'`、`maxImageRefs=8` | `refWire` 是**传输线格式**，被当成**模式语义**；容量未按 mode 区分（2.5 reference 实为 5，keyframe 为 2） |
| Adapter | `imageCount>=2 ⇒ refWire='agnes_keyframes'`；`providerOptions.videoMode` 只在 `minimax_h3_content` 分支赋值 | canonical `videoMode` 在 agnes 链路丢失；provider 只能靠 `refWire` 猜 |
| Provider | `useKeyframe = images>=2 && (refWire==='agnes_keyframes' || videoMode==='first_last_frame' || videoMode!=='reference_to_video')` | 负向默认：只要不是显式 `reference_to_video`，2 图必落 keyframe；与 S4 意图相反 |
| UI | `inferVideoDockMode()` 默认 `hasImage ? 'image_to_video' : 'text_to_video'`，只有 `supportsReferenceToVideo` 为真才允许切参考 | 能力声明为 false ⇒ 用户根本没有正确入口；默认把 2 图压成 image_to_video |

生态对照（吸收而非重复造轮子）：Claude Code / Codex 的工具 schema 用**判别联合**表达互斥模式，
上游 pi-agent 的执行链是 `prepareArguments → validateToolArguments → execute`（副作用前确定性收敛），
两者共同点是「**模式是显式枚举，参数白名单由模式决定**」。本项目当前靠 `videoMode !== 'reference_to_video'`
这种负向兜底，正是相反的失败开放设计。

## 3. 目标 / 非目标

**目标**
1. agnes-video-2.5 的 ≥2 图默认走原生 `reference` 模式：最多 5 图全部送达、`aspect_ratio` 正常保留。
2. 首尾帧/关键帧变成**用户显式可选取的模式**，不再由「图数 ≥2」隐式触发；选中时仍严格按上游 keyframe 契约（2 图、无 `aspect_ratio`）。
3. 把「模式 → 原生 wire → 参数白名单 → 容量」收敛到 shared 的既有能力层，adapter/provider/UI 只消费同一份判据，消除三处各自推导。
4. `GenerationRecord.metadata` 可观测 `effectiveNativeMode`、`referenceImageCount`、`ignoredRefs`，无需抓包即可复算请求形态。
5. 全链路回归锁：shared 能力、adapter 元数据、provider body、UI 模式推断四层测试 + 变异自检。

**非目标**
- 不改 #1053 的 keyframe 去 `aspect_ratio` 契约，也不回滚其精确文案。
- 不改 agnes-video-v2.0 的 `extra_body.mode='keyframes'` wire（上游无 2.5 的 reference 能力）。
- 不改 prompt 组装 / 对象引用段绑定 / 积分计费退款链路。
- 不新增 provider、不引外部包、不改 runtime（本次改动全在 shared/agent/web/server，runtime 无引用）。
- 不在本刀改动 Seedance / fal / minimax-h3 的既有模式语义（只加兼容性测试防守与附录 A 的判据建模）。
- 不实现 Seedance 2.5 的 `draft/edit/extend`、不实现 Agnes 的音频/视频参考请求体（详见附录 A.5 下一阶段）。

## 4. 第一原则声明 + 等价物检索结论（不重复造轮子）

| 检索项 | 等价物 | 结论 |
|---|---|---|
| 模式能力声明 | `VideoModelCapabilities` + `resolveVideoModelCapabilities()` | ✅ **接线**：扩展既有布尔能力与标签，不新建能力注册表 |
| 模式→参数白名单 | `packages/shared/src/videoModelProfiles.ts:videoModeForbidsAspectRatio()`（#1053 已建） | ✅ **接线**：扩展为同族的纯谓词/查表，继续由 adapter/provider 共用 |
| 降级可观测 | `clampVideoGenerationInput()` + `droppedFields` + `GenerationRecord.metadata` | ✅ **接线**：容量截断与模式切换沿用既有记录通道，不新增字段落库 |
| 模式自动推断 | `apps/web/src/.../inferVideoDockMode.ts` | ✅ **接线**：只加「多图优先参考」条件，保留既有显式选择优先级 |
| 请求体构造 | `video-provider.ts:buildAgnes25VideoBody()` | ✅ **接线**：把负向默认改为正向 `nativeMode` 分派，text/reference/keyframe 三分支仍在原函数内 |
| 上游 pi-agent 哲学 | `prepareArguments → validateToolArguments → execute` | ✅ **吸收**：显式模式在 adapter 阶段确定并落 `droppedFields`，provider 只执行不再猜 |
| 生态最佳实践 | 判别联合 schema、副作用前校验、错误指名字段 | ✅ **吸收**：以 `effectiveNativeMode` 显式枚举替代 `!== reference_to_video` 兜底；不做通用校验引擎 |

## 5. 方案

### A. shared：能力层表达真实上游能力
`packages/shared/src/videoModelCapabilities.ts`
- `supportsReferenceToVideo`：`isOfficialH3...` **或** agnes-video-2.5 family（2.0 仍 false）。
- `supportsFirstLastFrame`：agnes 2.5 置 true；同时让 `firstLastFrameLabel='关键帧过渡'`
  （UI chip 实际取该字段），与 Seedance 的「严格首尾帧」区分，避免用户误以为能锁定末帧。
- `maxImageRefs` 语义标记为「reference 模式容量」；agnes 2.5 收敛到 5（keyframe 固定 2）。
- 新增纯函数 `resolveAgnesNativeMode({videoMode, imageCount}) → {nativeMode, reason}`（已实现），
  与 `videoModeForbidsAspectRatio()` 同文件（`videoModelProfiles.ts`），作为 adapter 的模式判据与可观测来源；
  `reason` 落 `metadata.modeReason`。provider 侧用正向判据（`refWire==='agnes_keyframes' || videoMode==='first_last_frame'`）
  与之一致，不再各自推导。

### B. adapter：模式显式化 + 可观测
`packages/agent/src/studio/generation-adapter.ts`
- 所有 refWire 分支统一把 canonical `videoMode` 写入 `providerOptions.videoMode`（现仅 H3 写入）。
- agnes 分支不再以 `imageCount>=2` 直接定 keyframe：
  - `videoMode==='first_last_frame' && imageCount===2` → `refWire='agnes_keyframes'`；
  - 其它有图场景 → `refWire='agnes_single_image'`（provider 按 2.5 走 reference，v2.0 走既有 extra_body 兼容路径）；
  - 截断到 5 张时写 `droppedFields: { field:'referenceImages', reason:'native reference mode keeps at most 5 images' }`。
- `metadata` 增加 `effectiveNativeMode`，由 A 的纯函数计算；不新增 DB 字段。

### C. provider：正向模式分派
`packages/agent/src/tools/video-provider.ts:buildAgnes25VideoBody()`
- `useKeyframe` 改为**正向判据**：`options?.videoMode==='first_last_frame' || options?.refWire==='agnes_keyframes'`，
  删除 `videoMode!=='reference_to_video'` 负向兜底。
- `reference` 分支保持 5 图切片与 `aspect_ratio`；`keyframe` 分支保持无 `aspect_ratio`（#1053 不动）。
- 上游 `mode` 与 A 的 `effectiveNativeMode` 必须一致；测试同时断言两者。

### D. UI：让 S4 意图可达（2026-12-03 决策修正：开放 chip，不改默认）
**决策**：`inferVideoDockMode.ts` 的自动切换逻辑**保持不变**，不新增 `prefersReferenceForMultipleImages` 的自动切参考分支。
理由（PM 判断 + 生产证据）：
- 失败节点 `video-1796280898326-7` 的 `videoMode=image_to_video`——用户在 UI 上选的是**图生视频**，从未选首尾帧；
  `supportsFirstLastFrame=false` / `supportsReferenceToVideo=false` 使用户此前**根本没有**这两种 chip，无法表达意图。
  2 图走 keyframe 纯粹是系统内部隐式行为，不是用户选择。
- 因此根治点在 **B/C 行为层**：把 `image_to_video` + 2 图归位到 reference（用户本来选的语义），
  而非在 UI 层把默认改成 `reference_to_video`（那会让用户看到「我选了图生视频，却显示参考生成」的新困惑，是换一种错配）。
- 能力层（A 段）开放后，`VideoDockPanel.vue` 的「参考生成」与「关键帧过渡」chip 由能力布尔自动出现，
  想显式走参考/关键帧的用户有正规入口；显式 `first_last_frame` 仍最高优先，1 图仍 `image_to_video`。

**结果**：默认体验不变（UI 仍显示图生视频），底层请求形态被纠正（reference + 全图 + aspect_ratio）。
「关键帧过渡」chip 的 `firstLastFrameLabel='关键帧过渡'`，与 Seedance 的「严格首尾帧」区分，避免误导用户以为能锁定末帧。

### E. 回归与灰度
- 测试矩阵：`agnes-2.5 × {1图, 2图默认, 2图显式关键帧, 5图, 6图}` × `{aspectRatio 16:9}`；
  对照 `agnes-v2.0`、`h3-max`、`seedance` 各 1 条。
- 生产灰度：先按本刀用原会话复测 reference 模式出片，再切换默认；保留显式关键帧入口作为回滚路径。
- 回滚：shared 纯函数与 UI 条件分支逐处 revert；已产生的 generation 记录不变，无数据迁移。

## 6. 验收判据
1. agnes 2.5 + 2 图默认（`image_to_video`）：`metadata.effectiveNativeMode='reference'`、
   `modeReason='count:multi_image'`、`refWire != 'agnes_keyframes'`、provider body `mode='reference'` + `images` 含 2 张 +
   `aspect_ratio` 保留、生成成功。（本地单测已绿，生产待授权复测）
2. agnes 2.5 + 显式关键帧（`first_last_frame`）：2 图、`mode=keyframe`、无 `aspect_ratio`、
   `effectiveNativeMode='keyframe'`、`modeReason='explicit:first_last_frame'`、drop 可观测（#1053 契约不变）。
3. agnes v2.0 + 2 图：`extra_body.mode='keyframes'` 与改前逐字段一致（判据仅对 2.5 family 启用）。
4. UI：agnes 2.5 能力开放后，「参考生成」「关键帧过渡」chip 可见可达（capabilities 布尔驱动）；
   **默认模式不变**（仍 `image_to_video`），Seedance / H3 现有行为不变。
5. 变异自检：回退判据函数 / 能力布尔 / adapter 消费 / provider 正向判据四处，对应目标测试均转红（已实测）；恢复后全绿。
6. 静态：shared / agent 全量 vitest 干净；web 与 `vue-tsc -b` 以 CI 为准（本刀 web 无源码改动）；CI 全绿后另行授权合并部署。

## 7. 决策记录（原待拍板项已定）
- **两图默认模式**：✅ 决定归位到 reference（行为层纠正），但**不改 UI 默认模式**——只开放 chip 让显式意图可达。
  依据：生产证据显示用户选的是 `image_to_video`、无模式 chip，keyframe 是系统隐式行为而非用户意图；
  行为层归位属于「修复」而非「行为变更」，UI 自动切参考反而制造新困惑。
- **`maxImageRefs`**：Flash profile 当前已是 5（非 8），无需改动；本次未调整容量，仅由 reference 分支消费既有 clamp。
- **S4 prompt 参考图一致性段**：保持随 prompt 全文送达，本刀不改（refKey 绑定与 prompt 组装不在范围）。

---

## 附录 A · 上游模式能力矩阵与 Agent 选模判据（2026-12-03 补充调研）

### A.0 一手来源与证据口径

| 模型族 | 一手来源 | 证据口径 |
|---|---|---|
| Seedance 2.0 系列 | 火山方舟《Doubao Seedance 2.0 系列教程》 https://console.volcengine.com/ark/region:cn-beijing/docs/seedance-2-0 | 官方文档可证 |
| Seedance 2.5 / 2.5 Flash | 火山引擎 LAS《视频生成增强版/基础版》 http://docs.volcengine.com/docs/6492/2595411 | 官方文档可证；**项目尚未接入** |
| MiniMax-H3 | MiniMax 开放平台《视频生成》 https://platform.minimax.cn/docs/guides/video-generation ；《创建视频生成任务》 https://platform.minimax.cn/docs/api-reference/video-generation-v2-create | 官方文档可证 |
| Agnes Video 2.5 | https://www.agnes-ai.com/en/docs/agnes-video-25 | 官方文档可证 |
| Agnes Video 2.5 Flash | https://www.agnes-ai.com/en/docs/agnes-video-25-flash | 官方文档可证；keyframe 禁 `aspect_ratio` 另由生产 400 原文实证 |

### A.1 上游原生模式矩阵

| 模型族 | 文生视频 | 图生视频（首帧） | 首尾帧 | 参考/全能参考 | 其它原生模式 | 容量与画幅约束 |
|---|---|---|---|---|---|---|
| **Seedance 2.0 系列**（2.0 / Fast / Mini） | `content:[text]` | `image_url + role=first_frame` | 2 张图，`role=first_frame`/`last_frame`；官方明确「需严格保障首尾帧一致时优先用此模式」 | `reference_image` ≤9、`reference_video` ≤3、`reference_audio` ≤3；不支持「文本+音频」「纯音频」 | 视频编辑、视频延长（≤3 段）、`return_last_frame`、联网搜索（仅纯文本） | 4–15s；480p/720p/1080p，仅 2.0 支持 4K；`ratio=adaptive` 时按首帧比例就近/保持 |
| **Seedance 2.5 / 2.5 Flash** | 同 2.0 | 同 2.0 | 同 2.0，2.5 `adaptive` 严格保持首帧比例 | 图片 1–30、视频 ≤10（单段 2–30s，总 ≤30s）、音频 ≤10；**2.5 支持纯音频参考**（2.0 不可）；`omni_reference_task_type`: `auto/reference/edit/extend` | **`draft=true` 样片两阶段**（2.5 独有）；`edit` 必须有 `reference_video`、`ratio=adaptive`、`duration=-1`；`extend` 必须有 `reference_video`、`ratio=adaptive` | 2.5 4K/30s；Flash 仅 480p/720p；`edit/extend` 的语义由显式 task type 提前校验 |
| **MiniMax-H3** | `t2va`：仅 text，`ratio` 必填且不可 `adaptive` | `i2va`：`first_frame`，`ratio` 恒 `adaptive`（传具体值会被忽略） | 2 张图 `first_frame`+`last_frame` | `r2va`：`reference_image` ≤9、`reference_video` ≤3、`reference_audio` ≤3，**混合总文件 ≤12**；音频参考须伴随图/视频 | H3-Context-IR（提示词增强）、视频再生成（`base_video`）、`generate_audio` | 768P/2K；4–15s；**首尾帧 role 与任意 `reference_*` role 互斥** |
| **Agnes Video 2.5** | `mode=text` | 由 `keyframe` 承载（首帧或尾帧至少一个） | `mode=keyframe`：`first_frame`/`last_frame` 至少一个；官方措辞为「尽力保真」 | `mode=reference`：`images` ≤8、`videos` ≤1、`audios` ≤3，总媒体 ≤12；媒体按内容/风格/动作/节奏参考，可重排重定时 | 视频参考带 `start_seconds`/`require_audio`；提示词占位符 `<Picture N>`/`<Audio N>`/`<Video N>` | size 720P/1080P/1K/2K；4–12s；text/reference 示例带 `aspect_ratio`，**keyframe 示例不带且生产实测拒绝** |
| **Agnes Video 2.5 Flash** | 同 2.5 | 由 `keyframe` 承载 | `keyframe`：`first_frame` 和/或 `last_frame` | `reference`：`images` ≤5、`audios` ≤3、**不支持 `videos`**；提示词占位符 `<Picture N>`/`<Audio N>` | — | size 固定 `720P`；4–12s；`n=1`；Flash 专有校验在建任务前执行，失败不计费 |

### A.2 关键语义区分（不能混为一谈）

1. **严格首尾帧**（Seedance 2.0/2.5、MiniMax-H3）：`first_frame`/`last_frame` role，输出画幅跟随/自适应输入；用户目标是「从 A 画面过渡到 B 画面」。
2. **关键帧控制**（Agnes 2.5 family）：`mode=keyframe`，至少一个首/尾帧；官方只承诺「尽力保真」，且**输出画幅由输入图决定、禁传 `aspect_ratio`**；不是严格首尾帧的同义词。
3. **参考/全能参考**（Seedance 全模态、MiniMax-H3 r2va、Agnes 2.5 reference）：媒体作为身份、风格、运镜、节奏的内容参考，可重排重定时；允许多图/视频/音频，通常可用 `aspect_ratio`。本项目 S4 场景属于此类。
4. **编辑/延长/样片**（Seedance 2.5 独有）：属于任务类型而非参考媒体数量问题，必须用 `omni_reference_task_type` / `draft` 显式表达，当前项目未接入。

### A.3 项目现状对照（代码可证）

| 模型族 | 已接线部分 | 差距 |
|---|---|---|
| Seedance 2.0（APIMart） | `profile.maxImageRefs=9/maxVideoRefs=3/maxAudioRefs=3` 与官方一致；`first_last_frame` 走 `image_with_roles` | ① `image_to_video` 单图走 `image_urls`（`reference_image`），官方单图首帧应可用 `first_frame`；② `supportsReferenceToVideo=false` 但 adapter 非首尾分支仍发送 refs，能力声明与后端不一致；③ Seedance 2.5 的 `draft/edit/extend` 未接 |
| MiniMax-H3 | 官方 9 图/3 视频/3 音频与 profile 一致；provider 已按 `reference_to_video` 切 `reference_*` role、按 `first_last_frame` 切首/尾 role，且两路互斥；i2v 不传 `ratio` 符合官方 | ① 未做「混合总文件 ≤12」联合校验；② UI 仅 H3 开放参考模式，模型语义表达正确但能力判定来源单一 |
| Agnes 2.5 Flash | keyframe 去 `aspect_ratio` 已上线（#1053）；provider 已有 5 图 reference 分支 | ① profile `maxImageRefs=8`（非 Flash 值）未收敛到 Flash 的 5；② `audios` 官方支持 ≤3，本项目直接 drop；③ reference 模式未在 UI 暴露；④ ≥2 图隐式 keyframe（本规格主体缺陷）；⑤ prompt 用 `@Image/I1`，官方 reference 占位符是 `<Picture N>`，可能影响指令遵循 |
| Agnes 2.5（非 Flash） | profile 与 v2.0 共用 wire | 官方支持视频参考（≤1）与音频参考（≤3），本项目 drop 为 metadata_only |

### A.4 Agent 选模判据（目标态，给 agent/编排层用）

输入信号优先级从高到低：

1. **显式模式**：UI chip / 请求 `videoMode` / prompt 中的「参考生成」「首尾帧」「关键帧过渡」等字面量。
   - 必须通过能力门；不支持则 **fail-closed**（返回可操作错误 + `droppedFields`），禁止静默降级到另一种模式。
2. **角色化参考内容**：`imageWithRoles[{first_frame,last_frame}]`、`role=reference_*`、refKey/label 明确写「首帧/尾帧/身份锚点/定场/声音参考」。
   - 有 `first_frame`/`last_frame` role ⇒ 首尾帧/关键帧；有任意 `reference_*` role ⇒ 参考模式；两者同时出现 ⇒ 参数错误（上游互斥）。
3. **prompt / 上游节点语义**：`对象引用段`、`@I1`、`保持主体身份一致`、`参考图一致性`、`风格/运镜/声音参考` ⇒ 参考模式；`从…过渡到…`、`定格为…`、`首帧/尾帧` ⇒ 首尾帧/关键帧。
4. **数量兜底**（仅在前三项都无信号时）：0 媒体 ⇒ text；1 图 ⇒ i2v；2 图且模型支持参考 ⇒ reference（Agnes 2.5 本规格）；≥3 图 ⇒ reference。
5. **能力门与容量**：按 `VideoModelCapabilities` 决定可否使用该模式；按模式容量截断并写 `droppedFields`；`aspect_ratio` 由模式白名单决定（Agnes keyframe / MiniMax-H3 i2v 禁用或忽略）。

输出契约：`GenerationRecord.metadata` 增 `effectiveNativeMode`（`text|i2v|first_last|keyframe|reference|edit|extend|draft`）与 `modeReason`（命中哪一级判据），让 agent 与用户都能复算「为什么选了这个模式」，无需抓上游包。

### A.5 对 §5 方案的调整

- A 段能力层不再只为 agnes 2.5 加布尔，而是补齐三族共有能力：`supportsFirstFrame`、`supportsFirstLastFrame`、`supportsReferenceToVideo`、`supportsReferenceVideo`、`supportsReferenceAudio`、`supportsModeEdit/Extend/Draft`、`maxRefsPerMode`、`ratioRule`。
- 新增 shared 纯函数 `resolveNativeVideoMode({capabilities, explicitMode, roleHints, semanticHints, counts})`，替代各 provider 的负向兜底；adapter/provider/UI 只消费该函数结果。
- B/C/D 三段的 agnes 改动保持，但模式来源改为上述统一判据；Seedance 2.0 单图首帧、H3 总文件上限纳入同一批回归测试。
- Seedance 2.5 的 `draft/edit/extend` 与 Agnes 的音频参考属于**下一阶段能力接线**，本刀只建模能力位与判据，不实现 provider 请求体，避免一次跨太多上游。
