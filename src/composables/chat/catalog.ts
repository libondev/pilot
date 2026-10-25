import type { ChatModelRef, ChatThinkingLevel, ModelCatalog } from '../../../shared/chat/chat.js'
import { computed, readonly, ref } from 'vue'
import { errorText } from '../../i18n/errors.js'
import { electronApi as api } from '../../ipc/electron-api.js'
import { active } from './state.js'

/**
 * The model catalog and everything derived from it: which models a select offers, how a model is
 * spelled as a setting value and whether the open conversation may think at all. Refreshed whenever
 * the provider settings change, so an edit in settings is reflected without a restart.
 */

const catalog = ref<ModelCatalog>({ models: [], error: null })
const catalogLoading = ref(false)

export const chatCatalog = readonly(catalog)
export const chatCatalogLoading = readonly(catalogLoading)

export const availableModels = computed(() =>
  catalog.value.models.filter((model) => model.available),
)

/**
 * The effort levels a model offers, `off` included: the slider's option list. Empty for a model
 * that declared no tiers, which hides the slider entirely.
 */
export const modelEffortLevelsOf = (model: ChatModelRef | null | undefined) => {
  const found =
    model &&
    catalog.value.models.find(
      (entry) => entry.providerId === model.providerId && entry.modelId === model.modelId,
    )
  const tiers = found?.thinkingLevels ?? []

  return tiers.length > 0 ? (['off', ...tiers] as const) : []
}

/** The effort levels of the open conversation's model — this is the list the effort slider renders. */
export const chatEffortLevels = computed<readonly ChatThinkingLevel[]>(() =>
  modelEffortLevelsOf(active.value?.session.model),
)

export const refreshChatCatalog = async () => {
  if (!api) {
    return
  }

  catalogLoading.value = true

  try {
    catalog.value = await api.chat.catalog()
  } catch (cause) {
    catalog.value = { models: [], error: errorText(cause) }
  } finally {
    catalogLoading.value = false
  }
}

/**
 * The value a select and settings.json use for a model. Kept beside its parser so the two cannot
 * drift apart: provider ids are slugs, so the first slash is the boundary and a model id keeps its own.
 */
export const modelValueOf = (model: ChatModelRef | null | undefined) =>
  model ? `${model.providerId}/${model.modelId}` : ''

type ChatModelOption = { value: string; label: string }
type ChatModelOptionEntry =
  | ChatModelOption
  | { type: 'group'; label: string; options: ChatModelOption[] }

/** One `group` entry per provider: the select renders these as list-group headers. */
export const chatModelOptions = computed<ChatModelOptionEntry[]>(() => {
  const groups = new Map<string, { type: 'group'; label: string; options: ChatModelOption[] }>()

  for (const model of availableModels.value) {
    const option = { value: modelValueOf(model), label: model.modelName }
    const group = groups.get(model.providerId)

    if (group) {
      group.options.push(option)
    } else {
      groups.set(model.providerId, { type: 'group', label: model.providerName, options: [option] })
    }
  }

  return [...groups.values()]
})

export const parseModelValue = (value: unknown): ChatModelRef | null => {
  if (typeof value !== 'string') {
    return null
  }

  const slash = value.indexOf('/')

  return slash > 0 && slash < value.length - 1
    ? { providerId: value.slice(0, slash), modelId: value.slice(slash + 1) }
    : null
}
