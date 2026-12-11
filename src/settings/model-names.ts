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

const isCount = (token: string) => /^\d{1,2}$/.test(token)

const isVersion = (token: string) => /^v?\d+(?:\.\d+)*$/i.test(token)

const wordOf = (token: string) => {
  const lower = token.toLowerCase()
  const brand = brandNames[lower]

  if (brand) {
    return brand
  }

  if (acronyms.has(lower)) {
    return lower.toUpperCase()
  }

  if (/^\d/.test(token)) {
    return token
  }

  return lower.charAt(0).toUpperCase() + lower.slice(1)
}

/** `ce/claude-opus-5-5` → `Claude Opus 5.5`; a fallback for a listing with no display name. */
export const humanizeModelId = (id: string) => {
  const base = id.trim().split('/').pop() ?? ''
  const tokens = base.split(/[-_\s:]+/).filter(Boolean)
  const merged: string[] = []

  for (const token of tokens) {
    const last = merged[merged.length - 1]

    // `5-5` and `v4-1` are one version; an 8-digit checkpoint stays its own token.
    if (last && isCount(token) && isVersion(last)) {
      merged[merged.length - 1] = `${last}.${token}`
      continue
    }

    merged.push(token)
  }

  return merged.map(wordOf).join(' ')
}

/** The name rule in one place: a real vendor name, then the catalog, then a readable id. */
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

    return {
      id: model.id,
      ...(name ? { name } : {}),
      ...(model.contextWindow !== undefined ? { contextWindow: model.contextWindow } : {}),
      ...(model.maxTokens !== undefined ? { maxTokens: model.maxTokens } : {}),
      ...(model.cost ? { cost: model.cost } : {}),
      ...(model.thinkingLevels?.length ? { thinkingLevels: model.thinkingLevels } : {}),
      ...(model.defaultThinkingLevel ? { defaultThinkingLevel: model.defaultThinkingLevel } : {}),
    }
  })

export const normalizeRemoteModels = async (
  models: readonly RemoteModel[],
  hints: ModelLimitsHints = {},
): Promise<RemoteModel[]> => {
  const catalogNames = await lookupModelNames(
    models.map((model) => model.id),
    hints,
  )

  return normalizeNames(models, catalogNames)
}
