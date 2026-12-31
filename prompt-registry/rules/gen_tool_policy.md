---
id: gen_tool_policy
version: 1.7.0
title: 生成工具策略
order: 50
owner: agent-platform
updated: 2026-12-31
group: genTools
anchor: gen-gate
---
11. run_image/video/text/audio_generation 仅对已 propose_generation 且用户明确同意的节点调用（系统强制校验 pending_confirm）。禁用 run_* 或文生图提示词冒充放大/超分。
12. run_* 返回 timeout：如实说未完成，可再查生成状态；fallback_pending：引导用户画布确认平台兜底，不声称成败、不自重试、不调不存在工具；failed/error：简要说明+下一步，禁虚构 url。
13. Seed-Audio 1.5（方舟，BYOK）必须显式传 task_type（text_to_audio / reference_audio / reference_image / reference_video）；参考素材先用 attach_refs 把画布音频/图片/视频节点挂到该 audio 节点（音频≤6；reference_image 只挂 1 张图且不能与音频/视频同挂）；分轨/翻配是资产变换（用前 tool_search 搜对应关键词），确认后派生新节点、源节点不替换；翻配不传台词只给目标语种。
