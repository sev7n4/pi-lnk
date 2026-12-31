---
name: video-timeline-editing
version: "1.1.0"
description: 视频编辑时间线、帧截取与帧级精修。用户说「把两个镜头剪成一条 / 连着播 / 合成一个视频 / 拼成一条成片 / 把镜头拼起来 / 截首帧 / 截尾帧 / 截当前帧 / 取某一秒的画面」时**先看本 skill**——拼接成片要走时间线草稿；截帧用 `video_frame_capture` 从已有视频节点服务端确定性抽帧并落 image 节点（零付费、不消耗积分）。也用于：把画布镜头/图片/音频拼成成片、插入图片指定时长、裁剪或排序片段、叠加旁白配乐、设置导出分辨率/格式，或先保存时间线再显式渲染。素材必须来自画布节点，禁止模型自报 URL。
---

# 视频编辑时间线（video-timeline-editing）

## 何时使用

- 多镜头短剧拼接、分镜成片合成、图片 + 视频混剪。
- **用户口语入口**：「把两个镜头剪成一条」「连着播」「合成一个视频」「拼成一条成片」「把镜头拼起来」——这些都指**一条**连贯成片，不是多个独立视频节点。命中即用 `video_timeline_create` 建草稿。
- **帧截取入口**：「截首帧 / 尾帧 / 当前帧 / 第 2.5 秒那一帧」——命中即用 `video_frame_capture(source_node_id, mode, ...)`，从画布已有 `video` 节点确定性抽帧，结果落一个新 `image` 节点（带 `frameCapture` 溯源），**不生成新视频、不消耗积分**。播放头不在视频片段上时返回 `playhead_not_on_video`，如实告知，不要拿相邻片段顶替。
- 旁白 / 配乐叠加，最多 2 条音频轨，同一轨内片段不得重叠。
- 需要「先保存草稿，用户确认后再渲染」的视频剪辑。

## 标准流程

1. **建草稿**：用 `video_timeline_create(source_node_ids, title)` 按视觉顺序引用画布已有 image/video/audio 节点。返回值 `nodeId` 是草稿节点；此步**不渲染**，也不创建生成任务。
2. **编辑**：用 `video_timeline_edit(node_id, ops)` 调整片段。ops 支持 `add_visual / add_audio / move_visual / trim / set_volume / remove / set_export / request_render`。任何错误整批拒绝，画布不会产生半状态。
   - ⚠️ `trim` 的字段名是 **`source_in_sec` / `source_out_sec`**（配合 `node_id`），**不是** `in_sec` / `out_sec` / `track_order`；传错字段会被整批拒绝，不要忽略 `ok:false`。
3. **请求确认**：确认要出片时，先调用 `video_timeline_edit(node_id, ops:[{op:"request_render"}])`，画布草稿进入 `status=pending_confirm` 且 `proposalKind=video_timeline_render`，用户可在卡片上查看并确认。
4. **渲染**：只有用户确认后，且节点仍带上述确认事实时，才调用 `video_timeline_render(node_id)`。返回 `generationRecordId` 与 `status=queued`；渲染约需十余分钟，成功后画布新增独立成片视频节点，草稿变为 `completed`。**同一草稿有在途渲染时重复调用会幂等返回既有任务，不要循环重试。**
5. **状态查询**：用 `tool_search` 检索「生成状态 / 生成任务」加载只读查询能力，再按 `generationRecordId` 核实真实状态（`queued/generating/completed/failed`）。草稿的 `pending_confirm` 只表示尚未提交渲染；不要在 `queued/generating` 期间反复重提或自行宣称已导出。

## 硬约束

- **成片意图硬路由（最高优先）**：用户说「剪成一条 / 连着播 / 合成一个视频 / 拼成一条成片」时，**必须**先 `video_timeline_create` 建一条草稿，把已有镜头按视觉顺序串起来；**不得**用「分别生成多个独立视频节点」代替——那是单镜生成路径，交付形态错误（用户要一条，你给两段）。已在画布上的独立视频节点可作为草稿素材引用，不需要重新生成。
- 素材只能传画布 `node_id`；不要传 URL、文件路径或你认为存在的文件名。
- 视觉轨按 `trackOrder` 无缝拼接；音频轨按 `start_sec` 对齐；同一 `audio_track_index` 内区间不得重叠。
- 默认成片在画面结束时裁掉过长音频；只有用户明确要求保留完整尾段时才设置 `keep_full_audio_tail=true`。
- 保存 / 编辑不等于渲染；没有用户确认不得调用 `video_timeline_render`。
- 若渲染能力未启用，如实说明需要服务端开启，不要反复重试或改走普通视频生成。

## 工具可用性

- `video_timeline_create` / `video_timeline_edit` / `video_timeline_render` / `video_frame_capture` 均为常驻工具，按名字直接调用。
- `video_frame_capture` 的 `mode` 为 `first` / `last` / `current` / `at`；`at` 需传 `at_sec`（秒），时间线工作台场景传 `scope='timeline'` + `playhead_sec` + `timeline_node_id`，由服务端统一解析时刻。能力位 `videoFrameCaptureEnabled=false` 时如实说明服务端未启用。
- 工具不在你的列表里时先 `tool_search` 关键词「视频时间线」。
