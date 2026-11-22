import type { ProviderThinkingParams } from './model-provider-schema.js'

/** Named by the body they produce, not by a dialect: the values are what an endpoint's docs show. */
export type ThinkingFormatPreset = {
  id: string
  params: ProviderThinkingParams
}

export const thinkingFormatPresets: readonly ThinkingFormatPreset[] = [
  {
    // DeepSeek, Xiaomi MiMo, Z.ai GLM: {"thinking": {"type": "enabled" | "disabled"}}
    // A binary toggle, so every level past `off` sends the same body.
    id: 'thinking',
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
    id: 'enable_thinking',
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
    id: 'chat_template_kwargs',
    params: {
      off: { chat_template_kwargs: { enable_thinking: false } },
      low: { chat_template_kwargs: { enable_thinking: true } },
      medium: { chat_template_kwargs: { enable_thinking: true } },
      high: { chat_template_kwargs: { enable_thinking: true } },
      max: { chat_template_kwargs: { enable_thinking: true } },
    },
  },
  {
    // Generic reasoning_effort. `max` maps to `xhigh`, OpenAI's largest value; an endpoint that
    // rejects it needs a custom body or a level alias.
    id: 'reasoning_effort',
    params: {
      off: { reasoning_effort: 'none' },
      low: { reasoning_effort: 'low' },
      medium: { reasoning_effort: 'medium' },
      high: { reasoning_effort: 'high' },
      max: { reasoning_effort: 'xhigh' },
    },
  },
]

/** The request-body parameters of one format, or undefined when the id names no preset. */
export const thinkingFormatParams = (id: string): ProviderThinkingParams | undefined =>
  thinkingFormatPresets.find((preset) => preset.id === id)?.params

/** Endpoints pi cannot recognize but whose format is known; an explicit `thinkingParams` wins. */
const detectedEndpoints: readonly { includes: string; preset: string }[] = [
  { includes: 'xiaomimimo.com', preset: 'thinking' },
  { includes: 'api.deepseek.com', preset: 'thinking' },
  { includes: 'dashscope.aliyuncs.com', preset: 'enable_thinking' },
]

export const detectThinkingParams = (baseUrl: string): ProviderThinkingParams | undefined => {
  const url = baseUrl.toLowerCase()

  for (const endpoint of detectedEndpoints) {
    if (url.includes(endpoint.includes)) {
      return thinkingFormatParams(endpoint.preset)
    }
  }

  return undefined
}
