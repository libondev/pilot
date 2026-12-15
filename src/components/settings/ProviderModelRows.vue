<script setup lang="ts">
import type { ChatThinkingLevel } from '../../../shared/chat/chat.js'
import type {
  ModelDefinition,
  RemoteModel,
  ThinkingLevelAliases,
} from '../../../shared/providers/model-provider-schema.js'
import { isNil } from 'pxd/utils/is'
import { computed, reactive, watch } from 'vue'
import {
  defaultModelThinkingLevels,
  isChatThinkingLevel,
  modelThinkingLevels,
} from '../../../shared/chat/chat.js'
import { zeroModelCost, type ModelCostRates } from '../../../shared/providers/model-catalog.js'
import { fallbackModelLimits, lookupModelMeta } from '../../settings/model-limits.js'
import { humanizeModelId } from '../../settings/model-names.js'

const props = defineProps<{
  providerId: string
  baseUrl: string
  remoteModels: RemoteModel[]
  remoteLoading: boolean
  remoteWarning: string
  remoteError: string
}>()

const emit = defineEmits<{ fetchModels: [] }>()

// The draft's own array: the parent reads it when it builds the ProviderDraft payload.
const models = defineModel<ModelDefinition[]>({ required: true })

const expanded = reactive(new Set<ModelDefinition>())

const aliasOpen = reactive(new Set<ModelDefinition>())

const modelOptions = computed(() =>
  props.remoteModels.map((model) => ({ value: model.id, label: model.id })),
)

const remoteById = computed(
  () => new Map(props.remoteModels.map((model) => [model.id, model] as const)),
)

/** The endpoint has not answered yet, so a new row would have nothing to pick from. */
const listingMissing = () => {
  return (
    props.remoteModels.length === 0 &&
    !props.remoteLoading &&
    !props.remoteWarning &&
    !props.remoteError
  )
}

/** A saved or typed id stays visible before the endpoint has been asked for anything. */
const optionsFor = (model: ModelDefinition) => {
  const options = modelOptions.value

  if (!model.id || options.some((option) => option.value === model.id)) {
    return options
  }

  return [{ value: model.id, label: model.id }, ...options]
}

watch(
  () => models.value,
  () => {
    expanded.clear()
    aliasOpen.clear()
  },
)

const addModel = () => {
  // First model of an endpoint that was never asked: the fetch saves the user a click on the picker.
  if (listingMissing() && props.baseUrl.trim()) {
    emit('fetchModels')
  }

  models.value.push({ id: '', name: '', thinkingLevels: [...defaultModelThinkingLevels] })
}

const removeModel = (index: number) => {
  const [removed] = models.value.splice(index, 1)

  if (removed) {
    expanded.delete(removed)
  }
}

const toggleLimits = (model: ModelDefinition) => {
  if (expanded.has(model)) {
    expanded.delete(model)
  } else {
    expanded.add(model)
  }
}

/** The id decides limits, price and modalities, so a fill only completes what the row is missing. */
const fillFromCatalog = async (model: ModelDefinition) => {
  const id = model.id.trim()

  if (!id) {
    return
  }

  const meta = await lookupModelMeta(
    id,
    { providerId: props.providerId, baseUrl: props.baseUrl },
    { refreshOnMiss: true },
  )

  // The id may have moved on — or the user may have typed a value — while the catalog loaded.
  if (model.id.trim() !== id) {
    return
  }

  if (isNil(model.modalities)) {
    model.modalities = meta?.modalities
  }

  if (meta?.modalities?.output.includes('image') && !isImageModel(model)) {
    setImageModel(model, true)
  }

  if (!isImageModel(model)) {
    if (isNil(model.contextWindow)) {
      model.contextWindow = meta?.context ?? fallbackModelLimits.contextWindow
    }

    if (isNil(model.maxTokens)) {
      model.maxTokens = meta?.output ?? fallbackModelLimits.maxTokens
    }

    // Remote `/models` wins when present; otherwise use models.dev thinking options, else defaults.
    if (isNil(model.thinkingLevels)) {
      const levels = meta?.thinkingLevels ?? defaultModelThinkingLevels

      model.thinkingLevels = levels.length > 0 ? [...levels] : undefined

      if (model.defaultThinkingLevel && !levels.includes(model.defaultThinkingLevel)) {
        model.defaultThinkingLevel = undefined
      }
    }
  }

  if (isNil(model.cost)) {
    model.cost = meta?.cost ? { ...meta.cost } : { ...zeroModelCost }
  }
}

// Saving waits for the queue, so a model picked and saved in one motion still carries the catalog values.
let pendingPrefill = Promise.resolve()

const prefillModel = (model: ModelDefinition) => {
  pendingPrefill = pendingPrefill.then(() => fillFromCatalog(model))
}

/** Fetched names are normalized; a typed id still gets a readable fallback. */
const nameOf = (id: string) => {
  const remote = remoteById.value.get(id)
  const name = remote?.name?.trim()

  return name && name !== id ? name : humanizeModelId(id)
}

/** A name still standing at the readable fallback belongs to the id, so a listing may replace it. */
const fillModelName = (model: ModelDefinition) => {
  const id = model.id.trim()
  const fallback = humanizeModelId(id)
  const current = model.name?.trim() ?? ''

  if (current && current !== id && current !== fallback) {
    return
  }

  model.name = nameOf(id)
}

/** The picked model's own price from the listing, when the listing carries one. */
const applyRemoteCost = (model: ModelDefinition) => {
  const cost = remoteById.value.get(model.id.trim())?.cost

  if (cost) {
    model.cost = { ...cost }
  }
}

/** The limits the listing declares, field by field; an absent figure is left for the catalog. */
const applyRemoteLimits = (model: ModelDefinition) => {
  const remote = remoteById.value.get(model.id.trim())

  if (!isNil(remote?.contextWindow)) {
    model.contextWindow = remote.contextWindow
  }

  if (!isNil(remote?.maxTokens)) {
    model.maxTokens = remote.maxTokens
  }
}

/** Applies gateway-declared thinking stops when present; keeps the row's defaults otherwise. */
const applyRemoteThinking = (model: ModelDefinition) => {
  const remote = remoteById.value.get(model.id.trim())

  if (remote?.thinkingLevels?.length) {
    model.thinkingLevels = [...remote.thinkingLevels]
    model.thinkingLevelAliases = keptAliases(model.thinkingLevelAliases, remote.thinkingLevels)
  }

  model.defaultThinkingLevel = remote?.defaultThinkingLevel
}

// A fetch only names rows still standing at the readable fallback; saved parameters are untouched.
watch(
  () => props.remoteModels,
  () => {
    for (const model of models.value) {
      fillModelName(model)
    }
  },
  { immediate: true },
)

const setModelId = (model: ModelDefinition, value: unknown) => {
  const next = typeof value === 'string' ? value : ''

  // Re-picking the same id is not a choice: every field, price included, stays as it is.
  if (next.trim() === model.id.trim()) {
    return
  }

  model.id = next

  // The id decides these, so a switch drops everything that described the previous model.
  model.name = nameOf(next.trim())
  delete model.cost
  delete model.contextWindow
  delete model.maxTokens
  delete model.modalities
  delete model.type
  delete model.thinkingLevels
  model.thinkingLevelAliases = undefined
  model.defaultThinkingLevel = undefined

  applyRemoteCost(model)
  applyRemoteLimits(model)
  applyRemoteThinking(model)

  if (model.id.trim()) {
    prefillModel(model)
  } else {
    model.thinkingLevels = [...defaultModelThinkingLevels]
  }
}

/** The queue save waits for; the parent drains it before building the payload. */
const flushPrefill = () => pendingPrefill

/** Fills only a missing price, for rows saved before pricing existed; limits stay untouched. */
const fillCost = async (model: ModelDefinition) => {
  const id = model.id.trim()

  if (!id || !isNil(model.cost)) {
    return
  }

  const meta = await lookupModelMeta(id, {
    providerId: props.providerId,
    baseUrl: props.baseUrl,
  })

  if (model.id.trim() !== id || !isNil(model.cost)) {
    return
  }

  model.cost = meta?.cost ? { ...meta.cost } : { ...zeroModelCost }
}

const prefillCosts = () => {
  for (const model of models.value) {
    if (model.id.trim() && isNil(model.cost)) {
      pendingPrefill = pendingPrefill.then(() => fillCost(model))
    }
  }
}

defineExpose({ flushPrefill, prefillCosts })

// An empty level list means the model cannot think at all, which hides the chat's effort slider.
const thinks = (model: ModelDefinition) => (model.thinkingLevels?.length ?? 0) > 0

const setThinks = (model: ModelDefinition, value: unknown) => {
  model.thinkingLevels = value === true ? [...defaultModelThinkingLevels] : undefined

  if (value !== true) {
    model.thinkingLevelAliases = undefined
    model.defaultThinkingLevel = undefined
  }
}

/** An alias for a stop the model no longer offers would contradict the level list, and the parser rejects it. */
const keptAliases = (
  aliases: ThinkingLevelAliases | undefined,
  levels: readonly ChatThinkingLevel[],
): ThinkingLevelAliases | undefined => {
  if (!aliases) {
    return undefined
  }

  const kept = Object.entries(aliases).filter(([level]) =>
    levels.includes(level as ChatThinkingLevel),
  )

  return kept.length > 0 ? (Object.fromEntries(kept) as ThinkingLevelAliases) : undefined
}

// Order and validity come from the scale, so a stored list is always canonical; none checked is off.
const setThinkingLevels = (model: ModelDefinition, value: unknown) => {
  const checked = Array.isArray(value) ? value.filter(isChatThinkingLevel) : []
  const levels = modelThinkingLevels.filter((level) => checked.includes(level))

  model.thinkingLevels = levels.length > 0 ? levels : undefined
  model.thinkingLevelAliases = keptAliases(model.thinkingLevelAliases, levels)

  // Unchecking the stop a default names leaves that default unreachable, and the parser rejects it
  if (model.defaultThinkingLevel && !levels.includes(model.defaultThinkingLevel)) {
    model.defaultThinkingLevel = undefined
  }
}

const toggleAliases = (model: ModelDefinition) => {
  if (aliasOpen.has(model)) {
    aliasOpen.delete(model)
  } else {
    aliasOpen.add(model)
  }
}

const aliasOf = (model: ModelDefinition, level: ChatThinkingLevel) =>
  model.thinkingLevelAliases?.[level]

const setAlias = (
  model: ModelDefinition,
  level: ChatThinkingLevel,
  field: 'label' | 'wire',
  value: string | number,
) => {
  // Kept untrimmed while typing: trimming each keystroke would swallow the space in a two-word label;
  // the parser trims again on save.
  const text = String(value)
  const aliases = { ...model.thinkingLevelAliases }
  const alias = { ...aliases[level] }

  if (text.trim()) {
    alias[field] = text
  } else {
    delete alias[field]
  }

  if (alias.label || alias.wire) {
    aliases[level] = alias
  } else {
    delete aliases[level]
  }

  model.thinkingLevelAliases =
    Object.keys(aliases).length > 0 ? (aliases as ThinkingLevelAliases) : undefined
}

/** The group's model-value must be a mutable array; the stored list is readonly. */
const checkedLevels = (model: ModelDefinition): string[] => [...(model.thinkingLevels ?? [])]

const thinkingLevelOptions = computed(() =>
  modelThinkingLevels.map((level: ChatThinkingLevel) => ({
    value: level,
    label: level.charAt(0).toUpperCase() + level.slice(1),
  })),
)

// `null` is what an emptied number field reports; the parser only understands absent or a count.
const setLimit = (
  model: ModelDefinition,
  field: 'contextWindow' | 'maxTokens',
  value: number | null | undefined,
) => {
  model[field] =
    typeof value === 'number' && Number.isFinite(value) ? Math.max(1, Math.floor(value)) : undefined
}

type CostField = {
  key: keyof ModelCostRates
  label: string
}

const costFields: CostField[] = [
  { key: 'input', label: 'settings.providers.form.costInput' },
  { key: 'output', label: 'settings.providers.form.costOutput' },
  { key: 'cacheRead', label: 'settings.providers.form.costCacheRead' },
  { key: 'cacheWrite', label: 'settings.providers.form.costCacheWrite' },
]

/** An absent price reads as zero, so the fields never show a blank. */
const costOf = (model: ModelDefinition): ModelCostRates => model.cost ?? zeroModelCost

/** Prices keep their decimals; a cleared or invalid field becomes the explicit zero. */
const setCost = (
  model: ModelDefinition,
  field: keyof ModelCostRates,
  value: number | null | undefined,
) => {
  model.cost = {
    ...costOf(model),
    [field]: typeof value === 'number' && Number.isFinite(value) ? Math.max(0, value) : 0,
  }
}

/** An image model answers `generate_image`, so the reply-shaping controls do not apply to it. */
const isImageModel = (model: ModelDefinition) => model.type === 'image'

const setImageModel = (model: ModelDefinition, value: unknown) => {
  if (value === true) {
    model.type = 'image'
    delete model.contextWindow
    delete model.maxTokens
    delete model.thinkingLevels
    delete model.thinkingLevelAliases
    delete model.defaultThinkingLevel
  } else {
    delete model.type
  }
}
</script>

<template>
  <div>
    <div class="flex items-center justify-between gap-2">
      <span class="text-xs font-medium text-foreground">
        {{ $t('settings.providers.form.models') }}
      </span>

      <div class="flex items-center gap-1">
        <PButton
          variant="ghost"
          :loading="remoteLoading"
          :disabled="remoteLoading || !baseUrl.trim()"
          @click="emit('fetchModels')"
        >
          {{ $t('settings.providers.form.fetchModels') }}
        </PButton>

        <PButton :variant="models.length ? 'ghost' : 'primary'" @click="addModel">
          {{ $t('settings.providers.form.addModel') }}
        </PButton>
      </div>
    </div>

    <PAlert v-if="remoteError" variant="error" class="mbs-2">{{ remoteError }}</PAlert>

    <PAlert v-else-if="remoteWarning" variant="warning" class="mbs-2">
      {{ remoteWarning }}
    </PAlert>

    <div v-for="(model, index) in models" :key="index" class="space-y-1 mbs-2">
      <div class="flex items-center gap-2">
        <PButton
          icon-only
          variant="ghost"
          :aria-label="$t('settings.providers.form.toggleLimits')"
          :aria-expanded="expanded.has(model)"
          :title="$t('settings.providers.form.toggleLimits')"
          @click="toggleLimits(model)"
        >
          <ITablerChevronRight
            class="motion-safe:transition-transform"
            :class="expanded.has(model) ? 'rotate-90' : ''"
          />
        </PButton>

        <div class="grid min-w-0 flex-1 gap-2 sm:grid-cols-2">
          <PSelect
            class="w-full"
            :model-value="model.id"
            :options="optionsFor(model)"
            filterable
            allow-create
            position="bottom-start"
            :placeholder="$t('settings.providers.form.modelId')"
            :search-placeholder="$t('settings.providers.form.searchModels')"
            :aria-label="$t('settings.providers.form.modelId')"
            @update:model-value="setModelId(model, $event)"
          />

          <PInput
            v-model="model.name"
            :placeholder="$t('settings.providers.form.modelName')"
            :aria-label="$t('settings.providers.form.modelName')"
          />
        </div>

        <PButton
          icon-only
          variant="ghost"
          class="text-red-900"
          :aria-label="$t('settings.providers.form.removeModel')"
          :title="$t('settings.providers.form.removeModel')"
          @click="removeModel(index)"
        >
          <ITablerTrash />
        </PButton>
      </div>

      <div v-if="expanded.has(model)" class="grid gap-2 pt-1 sm:grid-cols-2 sm:ps-10 sm:pe-10">
        <PFormItem
          :label="$t('settings.providers.form.contextWindow')"
          label-class="text-xs! text-foreground-secondary!"
        >
          <PInputNumber
            :model-value="isImageModel(model) ? undefined : model.contextWindow"
            :min="1"
            :controls="false"
            :disabled="isImageModel(model)"
            thousands
            align="left"
            @update:model-value="setLimit(model, 'contextWindow', $event)"
          />
        </PFormItem>

        <PFormItem
          :label="$t('settings.providers.form.maxTokens')"
          label-class="text-xs! text-foreground-secondary!"
        >
          <PInputNumber
            :model-value="isImageModel(model) ? undefined : model.maxTokens"
            :min="1"
            :controls="false"
            :disabled="isImageModel(model)"
            thousands
            align="left"
            @update:model-value="setLimit(model, 'maxTokens', $event)"
          />
        </PFormItem>

        <PFormItem
          v-for="field in costFields"
          :key="field.key"
          :label="$t(field.label)"
          label-class="text-xs! text-foreground-secondary!"
        >
          <PInputNumber
            :model-value="costOf(model)[field.key]"
            :min="0"
            :step="0.0001"
            :controls="false"
            align="left"
            @update:model-value="setCost(model, field.key, $event)"
          />
        </PFormItem>

        <PFormItem
          :label="$t('settings.providers.form.modelParams')"
          label-class="text-xs! text-foreground-secondary!"
        >
          <div class="flex flex-wrap items-center min-h-8 gap-x-4 gap-y-2">
            <PSwitch
              :model-value="isImageModel(model)"
              :aria-label="$t('settings.providers.form.imageModel')"
              :active-label="$t('settings.providers.form.imageModel')"
              @change="setImageModel(model, $event)"
            />

            <PSwitch
              v-if="!isImageModel(model)"
              :model-value="thinks(model)"
              :aria-label="$t('settings.providers.form.thinking')"
              :active-label="$t('settings.providers.form.thinking')"
              @change="setThinks(model, $event)"
            />
          </div>
        </PFormItem>

        <PFormItem
          v-if="!isImageModel(model)"
          :label="$t('settings.providers.form.thinkingLevel')"
          label-class="text-xs! text-foreground-secondary!"
        >
          <div class="flex min-w-0 items-center gap-2">
            <PSelect
              class="min-w-0 flex-1"
              multiple
              :disabled="!thinks(model)"
              :model-value="checkedLevels(model)"
              :options="thinkingLevelOptions"
              :placeholder="$t('settings.providers.form.thinkingLevels')"
              :aria-label="$t('settings.providers.form.thinkingLevels')"
              @update:model-value="setThinkingLevels(model, $event)"
            />

            <PToggleButton
              icon-only
              :disabled="!thinks(model)"
              :model-value="aliasOpen.has(model)"
              :aria-label="$t('settings.providers.form.thinkingAlias')"
              :title="$t('settings.providers.form.thinkingAlias')"
              @update:model-value="toggleAliases(model)"
            >
              <ITablerSettings />
            </PToggleButton>
          </div>
        </PFormItem>

        <div
          v-if="thinks(model) && aliasOpen.has(model)"
          class="grid grid-cols-[1fr_1fr] items-center gap-2 sm:col-span-2"
        >
          <span class="text-xs text-foreground-secondary">
            {{ $t('settings.providers.form.thinkingLabel') }}
          </span>

          <span class="text-xs text-foreground-secondary">
            {{ $t('settings.providers.form.thinkingWire') }}
          </span>

          <template v-for="level in model.thinkingLevels" :key="level">
            <PInput
              :model-value="aliasOf(model, level)?.label ?? ''"
              :placeholder="level"
              class="[&_input::placeholder]:capitalize"
              autocomplete="off"
              @update:model-value="setAlias(model, level, 'label', $event)"
            />

            <PInput
              :model-value="aliasOf(model, level)?.wire ?? ''"
              autocomplete="off"
              :placeholder="level.toLocaleLowerCase()"
              @update:model-value="setAlias(model, level, 'wire', $event)"
            />
          </template>
        </div>
      </div>
    </div>

    <div v-if="!models.length" class="provider-model-placeholder h-10" aria-hidden="true" />
  </div>
</template>
