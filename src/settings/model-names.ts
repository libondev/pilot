import type { RemoteModel } from '../../shared/providers/model-provider-schema.js'
import type { ModelLimitsHints } from './model-limits.js'
import { lookupModelNames } from './model-limits.js'

const brandNames: Record<string, string> = {
  claude: 'Claude',
  deepseek: 'DeepSeek',
  ernie: 'ERNIE',
  gemini: 'Gemini',
  gemma: 'Gemma',
  glm: 'GLM',
  gpt: 'GPT',
  grok: 'Grok',
  hunyuan: 'Hunyuan',
  kimi: 'Kimi',
  llama: 'Llama',
  mimo: 'MiMo',
  minimax: 'MiniMax',
  mistral: 'Mistral',
  mixtral: 'Mixtral',
  openai: 'OpenAI',
  qwen: 'Qwen',
}
const acronyms = new Set(['ai', 'api', 'llm', 'moe', 'ocr', 'oss', 'tts', 'vl'])

const wordOf = (token: string) => {
  const lower = token.toLowerCase()
  if (brandNames[lower]) {
    return brandNames[lower]
  }
  if (acronyms.has(lower)) {
    return lower.toUpperCase()
  }
  return /^\d/.test(token) ? token : lower.charAt(0).toUpperCase() + lower.slice(1)
}

/** `ce/claude-opus-5-5` -> `Claude Opus 5.5`; a fallback for a listing with no display name. */
export const humanizeModelId = (id: string) => {
  const base = id.trim().split('/').pop() ?? ''
  const merged: string[] = []
  for (const token of base.split(/[-_\s:]+/).filter(Boolean)) {
    const last = merged[merged.length - 1]
    // `5-5` and `v4-1` join into one version; an 8-digit checkpoint stays separate.
    if (last && /^\d{1,2}$/.test(token) && /^v?\d+(?:\.\d+)*$/i.test(last)) {
      merged[merged.length - 1] = `${last}.${token}`
      continue
    }
    merged.push(token)
  }
  return merged.map(wordOf).join(' ')
}

export const normalizeNames = (
  models: readonly RemoteModel[],
  catalogNames: readonly (string | undefined)[],
): RemoteModel[] =>
  models.map((model, index) => {
    const provided = model.name?.trim()
    const name =
      provided && provided !== model.id
        ? provided
        : (catalogNames[index]?.trim() ?? '') || humanizeModelId(model.id)
    return name ? { ...model, name } : { ...model }
  })

export const normalizeRemoteModels = async (
  models: readonly RemoteModel[],
  hints: ModelLimitsHints = {},
): Promise<RemoteModel[]> =>
  normalizeNames(
    models,
    await lookupModelNames(
      models.map((model) => model.id),
      hints,
    ),
  )
