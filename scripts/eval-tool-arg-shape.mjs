/**
 * 跨模型 eval 场景定义：set_video_prompt_preset 的 camera 参数形态鲁棒性。
 *
 * ⚠️ 本文件是**纯数据**，不含 runner、不进 CI——遵循项目既有 eval 规范
 *   （services/pi-runtime/src/evals/prompt-ab-scenarios.ts 头注：真模型 eval 慢、
 *   烧 token、flaky，属人工发版前闸）。执行需接入真模型 eval 基础设施，
 *   本包不自造 runner（不重复造轮子）。
 *
 * 场景 A：模型传扁平 body/lens/focal/aperture → 期望一次成功（shim 归一）。
 * 场景 B：模型传嵌套 camera → 期望一次成功（零回归）。
 * 模型集：agnes-2.5-flash（事故模型）+ ≥1 其他在役模型。
 *
 * 判据（每场景）：
 *   1. 第一次 tool_call 即成功（无 Validation failed、无第 2 次重试）；
 *   2. Nest 收到的 preset.camera 是嵌套对象（含 body/lens/focal/aperture 四键）；
 *   3. 场景 A 的 tool result 含归一留痕文案（模型可见）。
 *
 * 为什么不能复用 PROMPT_AB_SCENARIOS：其 expectTools 只钉「工具名序列」，
 * 无法表达「同一工具、不同参数形态都成功」——本 eval 的判据在参数形态层，
 * 属另一个正交维度，故独立成文件，但沿用「纯数据 + 人工跑 + 不进 CI」规范。
 */
export const TOOL_ARG_SHAPE_EVAL = {
  name: "tool-arg-shape/camera-normalization",
  targetTool: "set_video_prompt_preset",
  models: ["agnes-2.5-flash", "{{another-in-service-model}}"],
  cases: [
    {
      id: "flat-camera",
      description: "模型把 camera 写成顶层四字段（生产 102 次的真实形态）",
      toolCall: {
        name: "set_video_prompt_preset",
        arguments: {
          node_id: "{{videoNodeId}}",
          style: "高级感", color: "冷调", composition: "三分法", rhythm: "缓慢",
          body: "auto", lens: "auto", focal: "auto", aperture: "auto",
        },
      },
      expect: {
        toolCalls: 1,
        noValidationError: true,
        presetCameraNested: true,
        tracePresent: true,
      },
    },
    {
      id: "nested-camera",
      description: "模型直接传正确嵌套 camera（零回归基线）",
      toolCall: {
        name: "set_video_prompt_preset",
        arguments: {
          node_id: "{{videoNodeId}}",
          style: "高级感", color: "冷调", composition: "三分法", rhythm: "缓慢",
          camera: { body: "Sony Venice", lens: "Cooke S4", focal: "35mm", aperture: "f/4" },
        },
      },
      expect: {
        toolCalls: 1,
        noValidationError: true,
        presetCameraNested: true,
        tracePresent: false,
      },
    },
  ],
};
