# Agnes Video 2.5 关键帧模式误传 aspect_ratio 根治设计

> 基线：`origin/master` @ `2eac9f51`
> 生产取证：会话 `cmx6a6uws01x8o801z4wksnh2`（`http://119.29.173.89:8888/workflow/cmx6a6uws01x8o801z4wksnh2`），
> 失败任务 `cmx7eennj09v7o8016pv6x4e8`（18:14:48）与 `cmx7ebsx909rjo8012ke28t6z`（18:12:35）；
> 近 50 条 generation 中 **7 条同型失败**（10:12–10:14 UTC），全部 `agnes-video-2.5-flash` /
> `refWire=agnes_keyframes` / `videoMode=image_to_video` / `aspectRatio=16:9` / 2 张参考图 /
> `chargedPoints=252 → refundedPoints=252(platform_failed)` / `errorCode=invalid_input`。
> `errorRaw` 原文：
> `Agnes video create 400: {"code":"invalid_request","message":"keyframe mode cannot set aspect_ratio; output follows the input image (request id: …)","data":{"param":"aspect_ratio"}}`
> 结论口径：**已实测**（生产 API 取证）/ **代码可证** / **上游官方文档可证**，严格区分。

## 1. 问题与根因链

### 1.1 现象
画布点击生成 → toast「生成参数不被该模型支持（如一次只能生成 1 张），请按模型限制调整后重试」；
诊断抽屉「请检查输入内容或补齐参考图后重试」+「让 Agent 诊断」；已自动退还 252 积分。

### 1.2 直接根因（代码可证）
`packages/agent/src/tools/video-provider.ts:buildAgnes25VideoBody()`：
- 第 216–223 行**无条件**写入 `aspect_ratio: options?.aspectRatio?.trim() || '16:9'`；
- 第 225–229 行在 `useKeyframe` 为真时把 `mode` 改为 `keyframe` 并写入 `first_frame` / `last_frame`；
- 结果同时发送 `mode=keyframe` + `aspect_ratio`，正是上游拒绝的组合。

`useKeyframe` 判定（第 210–214 行）为
`images.length>=2 && (refWire==='agnes_keyframes' || videoMode==='first_last_frame' || videoMode!=='reference_to_video')`；
生产 `videoMode=image_to_video`、`imageCount=2`、`meta.refWire=agnes_keyframes` ⇒ 命中。

### 1.3 上游契约（官方文档可证）
[Agnes Video 2.5 Flash 官方文档](https://www.agnes-ai.com/doc/agnes-video-25-flash) 明确：
- 生成模式 `text / keyframe / reference` 是**互斥**的，各有「不允许的媒体字段」；
- `keyframe` 示例请求体为 `model / prompt / seconds / mode / size / first_frame / last_frame`，**不含 `aspect_ratio`**；
- `text` / `reference` 示例才带 `aspect_ratio: "16:9"`；
- 「Video Size and Aspect Ratio」段：`keyframe` 输出画幅跟随输入图片，由 `aspect_ratio` 控制不适用。

生产 `errorRaw` 的 `data.param:"aspect_ratio"` 与文档一致 ⇒ 不是渠道 bug、不是限流，是**我方请求体构造错误**。

### 1.4 架构层缺陷（不止于一行补丁）
1. **mode × param 兼容性未建模**：`VideoModelProfile` / `VideoModelCapabilities` 只声明模型级
   `allowedAspectRatios` / `allowedResolutions`，没有任何「某模式禁用某参数」的契约；
   `clampVideoGenerationInput()` 因此从不 drop `aspectRatio`，降级记录（`droppedFields`）里看不到线索。
2. **同一规则散落两处、无单一真相源**：adapter 用 `refWire==='agnes_keyframes'` 表达关键帧意图，
   provider 又用 `videoMode!=='reference_to_video'` 重新推导一次；两处都可能漂移。
3. **错误文案误导**：`translateUpstreamFailure()` 把所有 `invalid_request` 统一翻译成
   「如一次只能生成 1 张」——那是 2026-11-28 为 agnes-image `n must be 1` 写的文案，
   套到视频关键帧场景让用户去改「张数」，既不可操作也拖慢诊断。
4. **确定性参数错误仍走完整扣费/退款链路**：7 × 252 积分的无谓占用；上游 400 前即可本地判定。

### 1.5 语义层观察（本刀不擅自改，列为 P1 待拍板）
用户 prompt 的「对象引用段：角色形象(I1)=身份锚点、场景基底(I2)=定场」+【参考图一致性】
属于**多图参考**语义（S4），但 adapter 对 `agnes-video-2.5-flash` 的 `imageCount>=2` 一律映射
`refWire=agnes_keyframes`（首尾帧），而 2.5 原生 `reference` 模式支持最多 5 图且允许 `aspect_ratio`。
即「用首尾帧模式承载多图参考意图」——这是更深的能力错配，改动会跨多场景回归，**单独拍板**。

## 2. 目标 / 非目标

**目标**
1. `agnes-video-2.5` family 在 `keyframe` 模式下请求体恒不含 `aspect_ratio`，会话可成功生成。
2. 把「keyframe 禁用 aspect_ratio」做成 shared 单一真相源，adapter 与 provider 共用，
   并通过既有 `droppedFields` 通道落可观测记录（复刻 2026-11-28 `n=1` 的成熟范式）。
3. 对上游 `keyframe mode cannot set <param>` 给出可操作的中文文案，不再误导为「一次只能生成 1 张」。
4. 全链路回归锁：provider body / adapter 降级 / 错误文案三层测试。

**非目标**
- 不改 `first_last_frame` / `reference_to_video` / Seedance / fal / minimax 的既有模式选择语义。
- 不新增错误码、不新增数据库字段、不新增 provider（复用 `invalid_input` / `droppedFields` / 现有链路）。
- 不实施 §1.5 的多图参考语义重映射（待产品拍板，另立规格）。
- 不做 UI 形态/文案改版（诊断抽屉文案由 `translateUpstreamFailure` 返回值驱动，无需改组件）。

## 3. 第一原则声明 + 等价物检索结论（不重复造轮子）

| 检索项 | 等价物 | 结论 |
|---|---|---|
| 参数按模型能力收敛 + 落降级记录 | `packages/shared/src/videoModelProfiles.ts:clampVideoGenerationInput` + `droppedFields` | ✅ **接线**：在既有 clamp 入口按 mode drop aspectRatio 并记 `droppedFields`，与 `n=1` 同范式，零新机制 |
| 参数合法性单一真相源 | `@lnkpi/shared` 纯函数导出（`videoModelProfiles.ts` 已有 `isAgnesVideo25Family` 等） | ✅ **接线**：新增一个纯谓词函数到 shared，adapter/provider 同时消费，消除两处规则漂移 |
| provider 请求体构造 | `packages/agent/src/tools/video-provider.ts:buildAgnes25VideoBody` | ✅ **接线**：只改此一处 body 构造，不新建 body builder |
| 错误码与文案 | `ErrorCode.invalid_input` / `mapMessageToErrorCode` / `translateUpstreamFailure`（已由 2026-11-28 落地） | ✅ **接线**：保留 `invalid_input` 归类，仅在其前置一条精确文案分支 |
| 上游 pi-agent 参数校验哲学 | `vendor/earendil-works/pi/packages/agent/src/harness/execution/tools.ts:prepareToolCall`：`prepareArguments`（确定性归一化）→ `validateToolArguments`（schema 校验）→ 执行；非法参数在**执行前**失败 | ✅ **吸收**：本项目等价物即 adapter clamp + provider body 构造；把非法组合在**发 HTTP 前**消灭，而非靠 400 事后补救 |
| 生态最佳实践（Claude Code / Codex / WorkBuddy） | ①工具 schema 收紧、未知字段拒绝（`z.strictObject` / `additionalProperties:false`）；②副作用前校验、错误必须指名具体字段；③结构化 `details` + hook 注入信号而非堆 prompt | ✅ **吸收**：①对应「mode×param 白名单」；②对应精确文案带 `data.param`；③对应 `droppedFields` 可观测 + 后续 signal-gap 路线，本刀不引外部包、不改 prompt 预算 |

## 4. 方案（三处改动，共享一条规则）

### 改动 A（shared，单一真相源）
`packages/shared/src/videoModelProfiles.ts` 新增纯谓词（含上游文档依据注释）：
```ts
export function videoModeForbidsAspectRatio(
  mode: 'text' | 'reference' | 'keyframe',
): boolean {
  return mode === 'keyframe'
}
```
- 仅描述 **mode × 参数**兼容性，不绑定具体模型；由调用方判定 2.5 family。
- 公开导出走既有 `index.ts: export * from './videoModelProfiles'`。

### 改动 B（adapter，降级可观测）
`packages/agent/src/studio/generation-adapter.ts:buildVideoProviderOptions()`：
- 在计算完 `refWire` 后，若 `isAgnesVideo25Family(resolvedKey, catalogGateway)` 且
  `refWire === 'agnes_keyframes'`，则调用 A 的规则把 `providerOptions.aspectRatio` 置 `undefined`，
  并向 `droppedFields` 追加
  `{ field: 'aspectRatio', reason: 'not allowed in keyframe mode (output follows input image)' }`。
- 作用：`GenerationRecord.metadata.droppedFields` 与 `providerOptions` 同时反映真实降级；
  即便 provider 未来改写也不会重新捡回该字段。

### 改动 C（provider，请求体正确）
`packages/agent/src/tools/video-provider.ts:buildAgnes25VideoBody()`：
- `aspect_ratio` 从「无条件写入」改为「仅当 `!videoModeForbidsAspectRatio(effectiveMode)` 时写入」，
  `effectiveMode` 即最终 `body.mode`（`keyframe` / `reference` / `text`）。
- `size` 保留（上游 keyframe 示例含 `size:"720P"`）；`first_frame` / `last_frame` 逻辑不变。
- 结果：`mode=keyframe` 时请求体与官方文档示例逐字段一致。

### 改动 D（错误文案，可操作）
`packages/shared/src/generationDiagnostics.ts:translateUpstreamFailure()`：
- 在 `invalid_input` 通用分支**之前**加精确分支：
  命中 `/keyframe mode cannot set\s+([a-z_]+)/i`，按参数名返回
  「关键帧模式下输出画幅由输入参考图决定，不支持设置宽高比；请移除宽高比设置，或改用文生视频/图片参考模式」。
- `mapMessageToErrorCode()` 保持 `invalid_input` 不变（已是 `invalid_request` → `invalid_input`），不新增码。

## 5. 验收判据
- provider：2 图 + `refWire=agnes_keyframes` + `aspectRatio=16:9` → body 无 `aspect_ratio`，有 `mode/keyframe/size/first_frame/last_frame`；
  text 与 reference 模式仍带 `aspect_ratio`（防过度修正）。
- adapter：2.5 + 2 图 → `providerOptions.aspectRatio === undefined` 且 `meta.droppedFields` 含 `field='aspectRatio'`；
  `agnes-video-v2.0` 行为不变。
- diagnostics：生产 `errorRaw` 原文 → 精确中文文案；`mapMessageToErrorCode` 仍 `invalid_input`；既有 n=1 文案不回归。
- 变异自检：删除任一处修复，对应测试必须变红。
- 静态：相关包 `vue-tsc -b` / vitest 定向全绿。

## 6. 风险与回滚
- 风险面：仅 agnes 2.5 + 关键帧组合；text/reference/v2.0/其它 provider 不受影响。
- 回滚：三处改动均为纯函数/条件分支，逐处 revert 即恢复原行为；无 DB / 配置 / 部署形态变更。
- 生产复测（需单独授权）：用原会话同模型 + 2 图重新生成一次，断言 `errorCode≠invalid_input` 且出片。
