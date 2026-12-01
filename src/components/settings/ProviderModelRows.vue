<script setup lang="ts">
import type { ChatThinkingLevel } from '../../../shared/chat/chat.js'
import type {
  ModelDefinition,
  ThinkingLevelAliases,
} from '../../../shared/providers/model-provider-schema.js'
import { computed, reactive, watch } from 'vue'
import {
  defaultModelThinkingLevels,
  isChatThinkingLevel,
  modelThinkingLevels,
} from '../../../shared/chat/chat.js'
import { zeroModelCost, type ModelCostRates } from '../../../shared/providers/model-catalog.js'
import { isModelImageSize } from '../../../shared/providers/model-provider-schema.js'
import {
  fallbackModelLimits,
  lookupModelCost,
  lookupModelLimits,
  lookupModelModalities,
} from '../../settings/model-limits.js'

const props = defineProps<{
  /** Catalog lookup hint: the id as typed, not necessarily a saved provider. */
  providerId: string
  baseUrl: string
}>()

// The draft's own array: the parent reads it when it builds the ProviderDraft payload.
const models = defineModel<ModelDefinition[]>({ required: true })

const expanded = reactive(new Set<ModelDefinition>())

const aliasOpen = reactive(new Set<ModelDefinition>())

/** The text still being typed in the image-size field; the model only takes the parsed list on commit. */
const imageSizeDrafts = reactive(new Map<ModelDefinition, string>())

watch(
  () => models.value,
  () => {
    expanded.clear()
    aliasOpen.clear()
    imageSizeDrafts.clear()
  },
)

const addModel = () => {
  models.value.push({ id: '', name: '', thinkingLevels: [...defaultModelThinkingLevels] })
}

const removeModel = (index: number) => {
  if (models.value.length > 1) {
    const [removed] = models.value.splice(index, 1)

    if (removed) {
      expanded.delete(removed)
    }
  }
}

const toggleLimits = (model: ModelDefinition) => {
  if (expanded.has(model)) {
    expanded.delete(model)
  } else {
    expanded.add(model)
  }
}

// Ownership is per fact: a value the user typed is kept, while data the last lookup wrote is refillable.
const catalogLimits = new WeakSet<ModelDefinition>()
const catalogCost = new WeakSet<ModelDefinition>()
const catalogModalities = new WeakSet<ModelDefinition>()

const canPrefillLimits = (model: ModelDefinition) =>
  catalogLimits.has(model) || (model.contextWindow === undefined && model.maxTokens === undefined)

const canPrefillCost = (model: ModelDefinition) =>
  catalogCost.has(model) || model.cost === undefined

const canPrefillModalities = (model: ModelDefinition) =>
  catalogModalities.has(model) || model.modalities === undefined

/** An unknown model gets the fallback limits and an explicit zero price, never a guessed rate. */
const fillFromCatalog = async (model: ModelDefinition) => {
  const id = model.id.trim()
  const fillLimits = canPrefillLimits(model)
  const fillCost = canPrefillCost(model)
  const fillModalities = canPrefillModalities(model)

  if (!id || (!fillLimits && !fillCost && !fillModalities)) {
    return
  }

  const hints = { providerId: props.providerId, baseUrl: props.baseUrl }
  const [limits, cost, modalities] = await Promise.all([
    lookupModelLimits(id, hints),
    lookupModelCost(id, hints),
    lookupModelModalities(id, hints),
  ])

  // The id may have moved on while the catalog was loading.
  if (model.id.trim() !== id) {
    return
  }

  if (fillModalities && canPrefillModalities(model)) {
    model.modalities = modalities

    if (modalities) {
      catalogModalities.add(model)
    } else {
      catalogModalities.delete(model)
    }
  }

  if (fillLimits && canPrefillLimits(model)) {
    const filled = limits ?? fallbackModelLimits

    model.contextWindow = filled.contextWindow
    model.maxTokens = filled.maxTokens
    catalogLimits.add(model)
  }

  if (fillCost && canPrefillCost(model)) {
    model.cost = cost ?? { ...zeroModelCost }
    catalogCost.add(model)
  }
}

// Saving waits for the queue, so a form typed and saved in one motion still carries the catalog
// values: the click that submits blurs the id field, which starts the lookup first.
let pendingPrefill = Promise.resolve()

const prefillModel = (model: ModelDefinition) => {
  pendingPrefill = pendingPrefill.then(() => fillFromCatalog(model))
}

/** The queue save waits for; the parent drains it before building the payload. */
const flushPrefill = () => pendingPrefill

/** Fills only a missing price, for rows saved before pricing existed; limits stay untouched. */
const fillCost = async (model: ModelDefinition) => {
  const id = model.id.trim()

  if (!id || !canPrefillCost(model)) {
    return
  }

  const cost = await lookupModelCost(id, {
    providerId: props.providerId,
    baseUrl: props.baseUrl,
  })

  if (model.id.trim() !== id || !canPrefillCost(model)) {
    return
  }

  model.cost = cost ?? { ...zeroModelCost }
  catalogCost.add(model)
}

const prefillCosts = () => {
  for (const model of models.value) {
    if (model.id.trim() && canPrefillCost(model)) {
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
  modelThinkingLevels.map((level: ChatThinkingLevel) => ({ value: level, label: level })),
)

// `null` is what an emptied number field reports; the parser only understands absent or a count.
const setLimit = (
  model: ModelDefinition,
  field: 'contextWindow' | 'maxTokens',
  value: number | null | undefined,
) => {
  catalogLimits.delete(model)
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
  catalogCost.delete(model)
  model.cost = {
    ...costOf(model),
    [field]: typeof value === 'number' && Number.isFinite(value) ? Math.max(0, value) : 0,
  }
}

/** Only a model that returns pictures can bill image output separately. */
const showsImageOutput = (model: ModelDefinition) =>
  model.type === 'image' || model.modalities?.output.includes('image') === true

/** Absent keeps image tokens at the text output rate, so clearing the field removes the key. */
const setImageCost = (model: ModelDefinition, value: number | null | undefined) => {
  catalogCost.delete(model)
  const { imageOutput: _current, ...rest } = costOf(model)

  model.cost =
    typeof value === 'number' && Number.isFinite(value)
      ? { ...rest, imageOutput: Math.max(0, value) }
      : rest
}

/** An image model answers `generate_image`, so the reply-shaping controls do not apply to it. */
const isImageModel = (model: ModelDefinition) => model.type === 'image'

const setImageModel = (model: ModelDefinition, value: unknown) => {
  if (value === true) {
    model.type = 'image'
  } else {
    delete model.type
    delete model.imageSizes
  }
}

const imageSizesText = (model: ModelDefinition) =>
  imageSizeDrafts.get(model) ?? (model.imageSizes ?? []).join(', ')

const editImageSizes = (model: ModelDefinition, value: string) => {
  imageSizeDrafts.set(model, value)
}

/** A token that is not `WxH` is dropped here: the provider parser would refuse the whole form. */
const commitImageSizes = (model: ModelDefinition) => {
  const value = imageSizeDrafts.get(model)

  if (value === undefined) {
    return
  }

  imageSizeDrafts.delete(model)

  const sizes = value
    .split(',')
    .map((entry) => entry.trim().toLowerCase())
    .filter(isModelImageSize)

  if (sizes.length > 0) {
    model.imageSizes = [...new Set(sizes)]
  } else {
    delete model.imageSizes
  }
}
</script>

<template>
  <div>
    <div class="flex items-center justify-between gap-2">
      <span class="text-xs font-medium text-foreground">
        {{ $t('settings.providers.form.models') }}
      </span>

      <PButton variant="ghost" @click="addModel">
        {{ $t('settings.providers.form.addModel') }}
      </PButton>
    </div>

    <div v-for="(model, index) in models" :key="index" class="space-y-1.5 not-last:mb-2">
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
          <PInput
            v-model="model.id"
            :placeholder="$t('settings.providers.form.modelId')"
            :aria-label="$t('settings.providers.form.modelId')"
            @change="prefillModel(model)"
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
          :disabled="models.length === 1"
          :aria-label="$t('settings.providers.form.removeModel')"
          :title="$t('settings.providers.form.removeModel')"
          @click="removeModel(index)"
        >
          <ITablerTrash />
        </PButton>
      </div>

      <div v-if="expanded.has(model)" class="grid gap-2 pt-1 sm:grid-cols-2 sm:ps-10 sm:pe-10">
        <PFormItem>
          <template #label>
            <span class="text-xs text-foreground-secondary">
              {{ $t('settings.providers.form.contextWindow') }}
            </span>
          </template>

          <PNumberInput
            :model-value="model.contextWindow"
            :min="1"
            :controls="false"
            thousands
            align="left"
            @update:model-value="setLimit(model, 'contextWindow', $event)"
          />
        </PFormItem>

        <PFormItem>
          <template #label>
            <span class="text-xs text-foreground-secondary">
              {{ $t('settings.providers.form.maxTokens') }}
            </span>
          </template>

          <PNumberInput
            :model-value="model.maxTokens"
            :min="1"
            :controls="false"
            thousands
            align="left"
            @update:model-value="setLimit(model, 'maxTokens', $event)"
          />
        </PFormItem>

        <PFormItem v-for="field in costFields" :key="field.key">
          <template #label>
            <span class="text-xs text-foreground-secondary">
              {{ $t(field.label) }}
            </span>
          </template>

          <PNumberInput
            :model-value="costOf(model)[field.key]"
            :min="0"
            :step="0.0001"
            :controls="false"
            align="left"
            @update:model-value="setCost(model, field.key, $event)"
          />
        </PFormItem>

        <PFormItem v-if="showsImageOutput(model)">
          <template #label>
            <span class="text-xs text-foreground-secondary">
              {{ $t('settings.providers.form.costImageOutput') }}
            </span>
          </template>

          <PNumberInput
            :model-value="costOf(model).imageOutput"
            :min="0"
            :step="0.0001"
            :controls="false"
            align="left"
            @update:model-value="setImageCost(model, $event)"
          />
        </PFormItem>

        <PFormItem
          v-if="isImageModel(model)"
          class="sm:col-span-2"
          :hint="$t('settings.providers.form.imageSizesHint')"
        >
          <template #label>
            <span class="text-xs text-foreground-secondary">
              {{ $t('settings.providers.form.imageSizes') }}
            </span>
          </template>

          <PInput
            :model-value="imageSizesText(model)"
            :placeholder="$t('settings.providers.form.imageSizesPlaceholder')"
            autocomplete="off"
            @update:model-value="editImageSizes(model, $event)"
            @change="commitImageSizes(model)"
          />
        </PFormItem>

        <div class="flex flex-wrap items-center min-h-7 gap-x-4 gap-y-2 sm:col-span-2">
          <PToggle
            :model-value="isImageModel(model)"
            :aria-label="$t('settings.providers.form.imageModel')"
            :active-label="$t('settings.providers.form.imageModel')"
            @change="setImageModel(model, $event)"
          />

          <PToggle
            v-if="!isImageModel(model)"
            :model-value="thinks(model)"
            :aria-label="$t('settings.providers.form.thinking')"
            :active-label="$t('settings.providers.form.thinking')"
            @change="setThinks(model, $event)"
          />

          <PButton
            v-if="!isImageModel(model)"
            size="xs"
            class="ms-auto"
            :disabled="!thinks(model)"
            @click="toggleAliases(model)"
          >
            {{ $t('settings.providers.form.thinkingAlias') }}
          </PButton>
        </div>

        <div v-if="!isImageModel(model)" class="sm:col-span-2">
          <PToggleButtonGroup
            size="xs"
            multiple
            class="capitalize"
            :disabled="!thinks(model)"
            :model-value="checkedLevels(model)"
            :options="thinkingLevelOptions"
            :aria-label="$t('settings.providers.form.thinkingLevels')"
            @update:model-value="setThinkingLevels(model, $event)"
          />

          <div
            v-if="thinks(model) && aliasOpen.has(model)"
            class="mbs-1.5 grid grid-cols-[auto_1fr_1fr] items-center gap-x-3 gap-y-1.5"
          >
            <span />

            <span class="text-xs text-foreground-secondary">
              {{ $t('settings.providers.form.thinkingLabel') }}
            </span>

            <span class="text-xs text-foreground-secondary">
              {{ $t('settings.providers.form.thinkingWire') }}
            </span>

            <template v-for="level in model.thinkingLevels" :key="level">
              <span class="text-xs min-w-12 capitalize text-foreground-secondary">
                {{ level }}
              </span>

              <PInput
                :model-value="aliasOf(model, level)?.label ?? ''"
                :placeholder="level"
                class="[&_input::placeholder]:capitalize"
                autocomplete="off"
                @update:model-value="setAlias(model, level, 'label', $event)"
              />

              <PInput
                :model-value="aliasOf(model, level)?.wire ?? ''"
                :placeholder="$t('settings.providers.form.thinkingWirePlaceholder')"
                autocomplete="off"
                @update:model-value="setAlias(model, level, 'wire', $event)"
              />
            </template>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>
