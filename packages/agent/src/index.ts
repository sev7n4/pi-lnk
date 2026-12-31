export { applyCanvasActions } from './tools/executor'
export { boundedFetch, upstreamFetch } from './tools/upstream-fetch'
export { createImageProvider, PlaceholderImageProvider, OpenAIImageProvider } from './tools/image-provider'
export { createImageEditProvider, ApimartImageEditProvider, SyncImageEditProvider } from './tools/image-edit-provider'
export { createSegmentProvider } from './tools/segment-provider'
export {
  createTextProvider,
  OpenAITextProvider,
  isDeepSeekV4Model,
  buildDeepSeekThinkingFields,
} from './tools/text-provider'

export {
  createVideoProvider,
  AgnesVideoProvider,
  resolveVideoParams,
  isFalVideoModel,
  isFalBaseUrl,
  isAgnesBaseUrl,
} from './tools/video-provider'
export { FalH3MaxVideoProvider, FAL_H3_MAX_ENDPOINTS } from './tools/fal-h3-max-video-provider'
export {
  MiniMaxH3VideoProvider,
  isMiniMaxH3Model,
  isMiniMaxBaseUrl,
  normalizeMiniMaxBaseUrl,
} from './tools/minimax-h3-video-provider'
export { createAudioProvider, OpenAITTSProvider } from './tools/audio-provider'
export { createVoiceStudioAudioProvider, VoiceStudioTTSProvider, probeVoiceStudioHealth, fetchVoiceStudioVoices, parseVoiceStudioVoicesResponse } from './tools/voice-studio-tts'
export type { VoiceStudioProviderOpts } from './tools/voice-studio-tts'
export {
  VOICESTUDIO_SPEAK_TIMEOUT_MS,
  VOICESTUDIO_HEALTH_TIMEOUT_MS,
  VOICESTUDIO_HEALTH_TTL_MS,
  VOICESTUDIO_VOICES_TIMEOUT_MS,
  VOICESTUDIO_UNAVAILABLE_MESSAGE,
} from './tools/voice-studio-tts'
export { StepFunDesignProvider } from './tools/stepfun-audio'
export type { StepFunDesignInput } from './tools/stepfun-audio'
export { StepFunMusicProvider } from './tools/stepfun-audio'
export type { MusicQueryResult, StepFunMusicInput } from './tools/stepfun-audio'
// Seed-Audio 1.5（火山方舟 Content Generation，2026-12-31 接入）
export {
  SeedAudioProvider,
  SeedAudioContractError,
  buildSeedAudioRequestBody,
  parseSeedAudioResponse,
  transloadSeedAudioArtifacts,
  SEED_AUDIO_MODEL_ID,
  SEED_AUDIO_GENERATE_PATH,
  SEED_AUDIO_DEFAULT_BASE_URL,
  SEED_AUDIO_GENERATION_TIMEOUT_MS,
  SEED_AUDIO_DUBBING_TIMEOUT_MS,
  SEED_AUDIO_TRANSLOAD_TIMEOUT_MS,
  SEED_AUDIO_PROMPT_MAX_CHARS,
  SEED_AUDIO_MAX_REFERENCE_AUDIOS,
  SEED_AUDIO_GENERATION_TASKS,
  SEED_AUDIO_TRANSFORM_TASKS,
} from './tools/seed-audio-provider'
export type {
  SeedAudioRequest,
  SeedAudioResult,
  SeedAudioAudioConfig,
  SeedAudioDubbingConfig,
  SeedAudioGlossaryItem,
  SeedAudioOutputFormat,
  SeedAudioIncludeItem,
  SeedAudioArtifactSink,
} from './tools/seed-audio-provider'
export type { ImageProvider, ProviderCredentialOpts, ImageGenerateOptions } from './tools/image-provider'
export type { ImageEditProvider, ImageEditInput } from './tools/image-edit-provider'
export type { SegmentProvider, SegmentPointInput } from './tools/segment-provider'
export type { TextProvider, TextGenerateOptions, TextGenerateResult, TextThinkingEffort } from './tools/text-provider'
export type { VideoProvider } from './tools/video-provider'
export type { AudioProvider, AudioGenerateOptions } from './tools/audio-provider'
export type { AgentStreamEvent, AgentMessage, AgentToolCall, AgentContext, AgentToolDefinition } from './types'
export type { PromptModeId, PromptModeDefinition } from './prompt-modes'
export {
  PROMPT_MODES,
  PROMPT_MODE_IDS,
  getPromptMode,
  tryRuleShortcut,
  heuristicMode,
  classifyPromptMode,
  buildGuideSystemOverlay,
  generatePromptContent,
  generatePromptFromUserInput,
  resolvePromptGenerateText,
} from './prompt-modes'
export type { GeneratePromptOpts } from './prompt-modes'
export { mergeRefsToPrompt } from './refs/merge-refs'
export type { MergeTextSource } from './refs/merge-refs'
export { generateTextWithImages, ECOMMERCE_VISION_SYSTEM, DEFAULT_VISION_USER_PROMPT } from './refs/vision-text'
export type { VisionTextOptions } from './refs/vision-text'
export { extractJsonObject } from './refs/json-extract'
export { generateVisionQaJson, parseVisionQaJson } from './refs/vision-qa-json'
export type { VisionQaJsonOptions, VisionQaJsonResult, ParsedVisionQaJson } from './refs/vision-qa-json'
export {
  appendImageRefsForTextOnlyPrompt,
  generateTextForRefs,
  supportsVisionTextModel,
  upstreamChatModel,
  isDeepSeekFlashVisionModel,
} from './refs/text-generation'
export type { TextGenerationWithRefsOptions } from './refs/text-generation'
export {
  buildAudioRequest,
  buildImageProviderOptions,
  buildImageProviderGenerateOptions,
  buildEffectiveImagePrompt,
  buildImageRefConsistencyBlock,
  imageRefDescriptorsFromRefs,
  providerReferenceImages,
  stripRefImagePromptTags,
  ensureSeedanceRefTags,
  ensureAgnesRefTags,
  buildAgnesRefConsistencyBlock,
  buildVideoRefConsistencyBlock,
  buildEffectiveVideoPrompt,
  buildVideoProviderOptions,
  buildVideoProviderGenerateOptions,
  Seedance1xUnsupportedError,
  VideoGenerationGateError,
} from './studio/generation-adapter'
export {
  buildImageEditRequest,
  buildEditPrompt,
  IMAGE_EDIT_PROMPT_PREFIX,
} from './studio/edit-adapter'
export {
  buildVideoReferenceBundle,
  deriveFrameAuthority,
  inferVideoScenario,
} from './studio/video-refs'
export type {
  VideoReferenceItem,
  VideoReferenceBundle,
  VideoScenario,
  VideoMode,
} from './studio/video-refs'
export type {
  AdapterMeta,
  BuiltAudioRequest,
  ImageRefDescriptor,
  ImageProviderGenerateOptions,
  BuiltVideoProviderOptions,
  VideoProviderGenerateOptions,
} from './studio/generation-adapter'
