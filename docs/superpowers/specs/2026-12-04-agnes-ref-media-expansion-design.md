# Agnes 参考媒体扩展（四刀改造·第4刀）设计

> 2026-12-04 立项。等价物检索结论：官方上游文档实证——Flash reference 模式 body 示例
> `{"mode":"reference","size":"720P","aspect_ratio":"16:9","audios":["https://…mp3"]}`（键名 `audios`）；
> 非 Flash `videos` 为对象数组 `{url（必填）, start_seconds?（默认0）, require_audio?}`；
> 占位符 `<Picture N>`/`<Audio N>`/`<Video N>` 按类型独立编号、从 1 起。仓内既有接线：
> `options.referenceVideos/referenceAudios` 已由 adapter 797-798 全链透传、apimart 分支已消费
> （`video_urls/audio_urls`）、clamp 按 `profile.maxVideoRefs/maxAudioRefs` 截断——本刀只补
> agnes profile 能力位 + drop 规则 + body 键 + 占位符，**不新增传输通道**。

## 1. 背景（上游事实与现状缺口）

| 维度 | 上游官方（agnes-video-2.5 家族） | 项目现状 | 缺口 |
| --- | --- | --- | --- |
| Flash 音频参考 | reference 模式 `audios` ≤3 | `maxAudioRefs: 0`，音频被 clamp 截断丢弃 | **未接** |
| 非Flash 视频参考 | `videos` ≤1（对象数组 url/start_seconds/require_audio） | `maxVideoRefs: 0`，drop 为 metadata | **未接** |
| 非Flash 音频参考 | `audios` ≤3 | 同上 | **未接** |
| prompt 占位符 | reference 模式用 `<Picture N>`/`<Audio N>`/`<Video N>` | agnes wire 无占位符注入；一致性块用 `@Image1`（seedance 官方措辞，agnes 上游不识别） | **措辞错位，影响指令遵循** |

## 2. 设计

### D-4.1 profile 能力位（shared，单一事实源）

- `agnes-video-2.5-flash`：`maxAudioRefs: 3`；`maxVideoRefs` 保持 0（官方 Flash 不支持 videos）。
- `agnes-video-2.5`（非 Flash）：`maxVideoRefs: 1`、`maxAudioRefs: 3`。
- 其余 profile 逐字节不变（回归锁）。`capabilities.supportsVideoRef/supportsAudioRef`
  随 profile 自动变 true（derive 自 `maxVideoRefs > 0`），前端 `unsupportedMediaRefs`
  警告自动解除，无需动 web。

### D-4.2 adapter drop 规则（fail-closed，复用既有 droppedFields 写点）

agnes wire（`agnes_single_image`/`agnes_keyframes`）下：

1. `effectiveNativeMode !== 'reference'`（keyframe/text）：`referenceAudios`/`referenceVideos`
   一律 drop，reason `referenceAudios omitted in <mode> mode` / `referenceVideos omitted in <mode> mode`
   （对齐既有 first_last 丢弃先例措辞）。provider 层兜底不送。
2. **无图不送**（保守 fail-closed）：reference 模式下 `images.length === 0` 且有 audio/video 参考时
   drop，reason `agnes reference requires at least one image reference`。官方示例均以 images 为锚，
   audio-only 行为无文档依据，不臆造。
3. reference 模式且有图：audios/videos 原样进入 providerOptions（clamp 已按 profile 截断）。

### D-4.3 provider body（video-provider，键名对齐上游实证）

`buildAgnes25VideoBody` reference 分支（`mode: 'reference'` 且有图）：

- Flash：`body.audios = options.referenceAudios`（clamp 已截 ≤3）；videos 不送。
- 非 Flash：`body.videos = referenceVideos.map(url => ({ url }))`（≤1；`start_seconds`/
  `require_audio` 无 UI/事实来源，**留扩展点不造数**）；`body.audios = referenceAudios`。
- keyframe 分支不送 audios/videos（adapter 已 drop，body 层双保险）。

### D-4.4 prompt 占位符对齐官方

- 新增 `ensureAgnesRefTags(prompt, bundle)`：reference 语境下按官方独立编号追加缺失的
  `<Picture N>`（图）/`<Audio N>`（音）/`<Video N>`（视）；已有（正则 `<Picture\s*N>` 等）
  不重复追加。
- 新增 `buildAgnesRefConsistencyBlock(bundle)`：中文一致性块，占位符用官方形式
  （`<Picture 1> / I1（label）：主参考，保持主体身份…`；音频/视频行按需）。
- `buildEffectiveVideoPrompt` agnes 分支（`refWire === 'agnes_single_image' || 'agnes_keyframes'`）：
  - `effectiveNativeMode === 'reference'` → `ensureAgnesRefTags` + `buildAgnesRefConsistencyBlock`；
  - `keyframe` → `buildFirstLastFrameConsistencyBlock`（首尾帧措辞与 keyframe 语义对齐，
    替换现用 @Image 措辞的通用块——官方 keyframe 模式不使用占位符）；
  - `text` → 原样（无媒体无块）。
- 行为面声明：agnes 已生产路径的提示词措辞变化（一致性块 + 占位符注入）是本刀目标本身
  （官方占位符对齐），模式裁决逻辑零变化。

### D-4.5 明确不做（边界）

- 不改 `resolveAgnesNativeMode` 委托口径（#1054 单一真相源，mode 裁决零变化）。
- 不做 audio-only reference（无文档依据，见 D-4.2-2）。
- 不做 `start_seconds`/`require_audio`（无 UI 来源与用户事实，留扩展点）。
- 非Flash `images` 上限维持现状 8（不在本刀范围）。

## 3. 验证门

- TDD 红→绿：profile 位 ×3、capabilities 联动、adapter drop ×3（keyframe/无图/正常透传）、
  provider body（flash audios/非Flash videos+audios/keyframe 不送）、占位符注入与去重、
  一致性块措辞、buildEffectiveVideoPrompt 三分支。
- 变异自检 ×4：profile 位翻转、drop 规则删除、videos 键名改坏、占位符正则改坏，各转红后恢复。
- shared/agent 全量 + 三包 tsc + CI 全绿后暂停，合并-部署-复测待授权。
