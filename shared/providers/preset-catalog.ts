import type { ChatThinkingLevel } from '../chat/chat.js'
import type { ModelDefinition } from './model-provider-schema.js'
import type { Model, Provider } from '@opencode-ai/models'
import { modelThinkingLevels } from '../chat/chat.js'

/**
 * Where a built-in preset gets its models. The list is not written by hand: a vendor renames and
 * retires endpoints faster than this file would be edited, so the models come from the catalog the
 * app already installs (`@opencode-ai/models`). build/model-catalog.ts runs the selection once at
 * build time and the form reads the result.
 */

/** How many models a preset starts with: a starting point, not a second catalog to browse. */
export const presetModelCount = 3

/**
 * The catalog provider each preset draws from. A preset that is absent keeps a hand-written list -
 * a local server serves whatever its user pulled, so no catalog describes it.
 */
export const presetCatalogProviders: Readonly<Record<string, string>> = {
  anthropic: 'anthropic',
  deepseek: 'deepseek',
  google: 'google',
  mimo: 'xiaomi-token-plan-cn',
  openai: 'openai',
  openrouter: 'openrouter',
}

/**
 * A checkpoint is the same model released again: the vendor appends the date to the name
 * ("DeepSeek V4 Flash 0731", "GPT-4o (2024-11-20)", "Qwen3 30B A3B 2507") and stops serving the one
 * before it. Both spellings are therefore one model, and only the newest of them belongs in a preset.
 */
const checkpointTail = /[\s(]+(?:\d{4}-\d{2}-\d{2}|\d{2}-\d{2}|\d{6}|\d{8}|\d{4})\)?$/

/** The name with every trailing checkpoint removed, which is what two releases of a model share. */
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

/** Only a conversational endpoint can answer a chat: image, speech and embedding models cannot. */
const isOffering = (model: Model) => {
  const [output, ...rest] = model.modalities.output

  return (
    (model.type === undefined || model.type === 'chat') &&
    // A retired model is not served any more, so it cannot be a sensible default
    model.status !== 'deprecated' &&
    // The chat renders text and nothing else, so a model that answers with images is not a default
    output === 'text' &&
    rest.length === 0
  )
}

/**
 * What a preset declares for a model that can think: the middle stops always, `off` when the
 * catalog offers a way to switch thinking off (a toggle, or an effort value naming the absence of
 * reasoning), and `max` only when the catalog lists that tier. A model that cannot think declares
 * nothing at all, which is what hides the chat's effort slider.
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

  return {
    id,
    name: model.name,
    released: model.release_date,
    definition: {
      id,
      name: model.name,
      ...(model.limit.context > 0 ? { contextWindow: model.limit.context } : {}),
      ...(model.limit.output > 0 ? { maxTokens: model.limit.output } : {}),
      ...(levels.length > 0 ? { thinkingLevels: levels } : {}),
      // A preset starts priced, so the cost line works without the user typing anything
      ...(model.cost
        ? {
            cost: {
              input: model.cost.input,
              output: model.cost.output,
              ...(model.cost.cache_read ? { cacheRead: model.cost.cache_read } : {}),
            },
          }
        : {}),
    },
  }
}

/** Same day releases: the longer name is the one that spells the checkpoint out, added last. */
const newer = (candidate: Candidate, seen: Candidate) =>
  candidate.released === seen.released
    ? candidate.name.length > seen.name.length
    : candidate.released > seen.released

/**
 * The models a preset starts with: the newest release of each model family, newest first. One entry
 * per family is what keeps a post-trained checkpoint from being listed beside the release it
 * replaced - only the checkpoint survives, because it is the newer of the two.
 */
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
