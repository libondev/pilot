import type { ProviderThinkingParams } from './model-provider-schema.js'

/**
 * The common thinking switches, as request-body parameters rather than dialect names: the values
 * are what an endpoint's own docs show, so the form fills them in and the user can also hand-edit
 * them. pi merges each level's object into the body only when that level is requested.
 */
export type ThinkingSwitchPreset = {
  id: string
  params: ProviderThinkingParams
}

export const thinkingSwitchPresets: readonly ThinkingSwitchPreset[] = [
  {
    // DeepSeek, Xiaomi MiMo, Z.ai GLM: {"thinking": {"type": "enabled" | "disabled"}}
    // The switch is binary, so every level past `off` sends the same body.
    id: 'thinking-type',
    params: {
      off: { thinking: { type: 'disabled' } },
      low: { thinking: { type: 'enabled' } },
      medium: { thinking: { type: 'enabled' } },
      high: { thinking: { type: 'enabled' } },
      max: { thinking: { type: 'enabled' } },
    },
  },
  {
    // Qwen on DashScope's OpenAI-compatible mode: {"enable_thinking": false | true}
    id: 'enable-thinking',
    params: {
      off: { enable_thinking: false },
      low: { enable_thinking: true },
      medium: { enable_thinking: true },
      high: { enable_thinking: true },
      max: { enable_thinking: true },
    },
  },
  {
    // Qwen served by vLLM/SGLang: {"chat_template_kwargs": {"enable_thinking": ...}}
    id: 'qwen-chat-template',
    params: {
      off: { chat_template_kwargs: { enable_thinking: false } },
      low: { chat_template_kwargs: { enable_thinking: true } },
      medium: { chat_template_kwargs: { enable_thinking: true } },
      high: { chat_template_kwargs: { enable_thinking: true } },
      max: { chat_template_kwargs: { enable_thinking: true } },
    },
  },
  {
    // Generic reasoning_effort. `max` maps to the largest value OpenAI's APIs accept; endpoints
    // that reject `xhigh` fail visibly, which the model's maxEffort flag is there to prevent.
    id: 'reasoning-effort',
    params: {
      off: { reasoning_effort: 'none' },
      low: { reasoning_effort: 'low' },
      medium: { reasoning_effort: 'medium' },
      high: { reasoning_effort: 'high' },
      max: { reasoning_effort: 'xhigh' },
    },
  },
]

/** The request-body parameters of one switch, or undefined when the id names no preset. */
export const thinkingSwitchParams = (id: string): ProviderThinkingParams | undefined =>
  thinkingSwitchPresets.find((preset) => preset.id === id)?.params

/**
 * Endpoints pi cannot recognize but whose switch is known. An explicit `thinkingParams` on the
 * provider always wins; this only fills the gap so the common providers work with no setup.
 */
const detectedEndpoints: readonly { includes: string; preset: string }[] = [
  { includes: 'xiaomimimo.com', preset: 'thinking-type' },
  { includes: 'api.deepseek.com', preset: 'thinking-type' },
  { includes: 'dashscope.aliyuncs.com', preset: 'enable-thinking' },
]

export const detectThinkingParams = (baseUrl: string): ProviderThinkingParams | undefined => {
  const url = baseUrl.toLowerCase()

  for (const endpoint of detectedEndpoints) {
    if (url.includes(endpoint.includes)) {
      return thinkingSwitchParams(endpoint.preset)
    }
  }

  return undefined
}
