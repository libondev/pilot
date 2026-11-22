import type { ChatThinkingLevel } from '../chat/chat.js'
import type { ModelDefinition } from './model-provider-schema.js'
import type { Model, Provider } from '@opencode-ai/models'
import { modelThinkingLevels } from '../chat/chat.js'
import { modelCostRatesOf } from './model-catalog.js'

/** Where a preset gets its models: the installed catalog, projected at build time. */

/** How many models a preset starts with: a starting point, not a second catalog to browse. */
export const presetModelCount = 3

/** The catalog provider each preset draws from; an absent one keeps a hand-written list. */
export const presetCatalogProviders: Readonly<Record<string, string>> = {
  anthropic: 'anthropic',
  deepseek: 'deepseek',
  google: 'google',
  mimo: 'xiaomi-token-plan-cn',
  openai: 'openai',
  opencode: 'opencode',
  'opencode-go': 'opencode-go',
  openrouter: 'openrouter',
}

/** A checkpoint is the same model released again under a dated name, so both are one family. */
const checkpointTail = /[\s(]+(?:\d{4}-\d{2}-\d{2}|\d{2}-\d{2}|\d{6}|\d{8}|\d{4})\)?$/

const familyNameOf = (name: string) => {
  let current = name.trim()

  for (;;) {
    const next = current.replace(checkpointTail, '').trim()

    if (next === current || !next) {
      return current
    }

    current = next
  }
}

/** A chat needs a text answer: pure image, speech and embedding endpoints cannot provide one. */
const isOffering = (model: Model) => {
  const outputs = model.modalities.output

  return (
    (model.type === undefined || model.type === 'chat') &&
    model.status !== 'deprecated' &&
    outputs.includes('text') &&
    outputs.every((output) => output === 'text' || output === 'image')
  )
}

/**
 * Middle stops always, `off` and `max` only when the catalog lists them; nothing when the model
 * cannot think, which hides the effort slider.
 */
const thinkingLevelsOf = (model: Model): ChatThinkingLevel[] => {
  if (model.reasoning !== true) {
    return []
  }

  const options = model.reasoning_options ?? []
  const effort = options.find((option) => option.type === 'effort')
  const values = effort?.type === 'effort' ? effort.values : []
  const declared = new Set<ChatThinkingLevel>(['low', 'medium', 'high'])

  if (
    options.some((option) => option.type === 'toggle') ||
    values.some((value) => value === null || value === 'none')
  ) {
    declared.add('off')
  }

  if (values.some((value) => value === 'max' || value === 'xhigh')) {
    declared.add('max')
  }

  // Below the middle of the scale, so the middle stops above do not imply it
  if (values.some((value) => value === 'minimal')) {
    declared.add('minimal')
  }

  return modelThinkingLevels.filter((level) => declared.has(level))
}

type Candidate = {
  id: string
  name: string
  released: string
  definition: ModelDefinition
}

const candidateOf = (id: string, model: Model): Candidate => {
  const levels = thinkingLevelsOf(model)
  const cost = modelCostRatesOf(model.cost)

  return {
    id,
    name: model.name,
    released: model.release_date,
    definition: {
      id,
      name: model.name,
      ...(model.limit.context > 0 ? { contextWindow: model.limit.context } : {}),
      ...(model.limit.output > 0 ? { maxTokens: model.limit.output } : {}),
      ...(cost ? { cost } : {}),
      ...(levels.length > 0 ? { thinkingLevels: levels } : {}),
      modalities: { input: [...model.modalities.input], output: [...model.modalities.output] },
    },
  }
}

/** Same day releases: the longer name is the one that spells the checkpoint out, added last. */
const newer = (candidate: Candidate, seen: Candidate) =>
  candidate.released === seen.released
    ? candidate.name.length > seen.name.length
    : candidate.released > seen.released

/** The newest release of each family, newest first; one entry per family skips replaced checkpoints. */
export const pickPresetModels = (provider: Provider | undefined): ModelDefinition[] => {
  if (!provider) {
    return []
  }

  const newest = new Map<string, Candidate>()

  for (const [id, model] of Object.entries(provider.models)) {
    if (!isOffering(model)) {
      continue
    }

    const candidate = candidateOf(id, model)
    const family = familyNameOf(model.name)
    const seen = newest.get(family)

    if (!seen || newer(candidate, seen)) {
      newest.set(family, candidate)
    }
  }

  return [...newest.values()]
    .sort(
      (left, right) =>
        right.released.localeCompare(left.released) || left.id.localeCompare(right.id),
    )
    .slice(0, presetModelCount)
    .map((candidate) => candidate.definition)
}
