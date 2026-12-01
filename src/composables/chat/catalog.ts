import type { ChatModelCatalog, ChatModelRef } from '../../../shared/chat/chat.js'
import { computed, readonly, ref } from 'vue'
import { modelValueOf, sameModel } from '../../../shared/chat/chat.js'
import { errorText } from '../../i18n/errors.js'
import { withApi } from '../../ipc/action.js'

/** The model catalog and what is derived from it: the select's options and the effort stops of a model. */

const catalog = ref<ChatModelCatalog>({ models: [], imageModels: [], error: null })
const catalogLoading = ref(false)

export const chatCatalog = readonly(catalog)
export const chatCatalogLoading = readonly(catalogLoading)

export const availableModels = computed(() =>
  catalog.value.models.filter((model) => model.available),
)

/** The models `generate_image` can draw with; kept apart because no chat can switch to one. */
// `?? []`: a renderer hot-reloaded over an older main process has no list to read yet
export const availableImageModels = computed(() =>
  (catalog.value.imageModels ?? []).filter((model) => model.available),
)

const modelChoiceOf = (model: ChatModelRef | null | undefined) =>
  model && catalog.value.models.find((entry) => sameModel(entry, model))

/**
 * The effort stops a model offers: exactly what it declares, with `off` only when it says it can be
 * switched off. Empty hides the slider; a shown slider puts `default` in front of these.
 */
export const modelEffortLevelsOf = (model: ChatModelRef | null | undefined) => [
  ...(modelChoiceOf(model)?.thinkingLevels ?? []),
]

/** The names a model gave its stops; a level absent here is labelled with its built-in text. */
export const modelEffortLabelsOf = (model: ChatModelRef | null | undefined) =>
  modelChoiceOf(model)?.thinkingLevelLabels ?? {}

export const refreshChatCatalog = async () => {
  catalogLoading.value = true

  const next = await withApi(
    (api) => api.chat.catalog(),
    undefined,
    (cause) => {
      catalog.value = { models: [], imageModels: [], error: errorText(cause) }
    },
  )

  if (next) {
    catalog.value = next
  }

  catalogLoading.value = false
}

/**
 * The value a select and settings.json use for a model. Kept beside its parser so the two cannot
 * drift: provider ids are slugs, so the first slash is the boundary and a model id keeps its own.
 */

type ChatModelOption = { value: string; label: string }
type ChatModelOptionEntry =
  | ChatModelOption
  | { type: 'group'; label: string; options: ChatModelOption[] }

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
