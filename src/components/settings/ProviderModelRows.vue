<script setup lang="ts">
import type { ChatThinkingLevel } from '../../../shared/chat/chat.js'
import type { ModelCostRates } from '../../../shared/providers/model-catalog.js'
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
import {
  fallbackModelCost,
  fallbackModelLimits,
  lookupModelCost,
  lookupModelLimits,
  lookupModelModalities,
} from '../../settings/model-limits.js'

const props = defineProps<{
  /** The provider the form starts from, as the catalog lookup hint. */
  providerId: string
  /** The endpoint typed into the form, as the catalog lookup hint. */
  baseUrl: string
}>()

// The rows are the draft's own array: rows are added and removed here, and the parent reads the
// result when it builds the ProviderDraft payload.
const models = defineModel<ModelDefinition[]>({ required: true })

// Which rows have their limits open. Collapsed is the default because most models need no change,
// and the catalog has already filled in a sane pair by the time the row is opened.
const expanded = reactive(new Set<ModelDefinition>())

// Renaming a stop, or sending a value the protocol has no name for, is an escape hatch: it stays
// folded away, because the switch and the level group are what most models need.
const aliasOpen = reactive(new Set<ModelDefinition>())

// A replaced draft (reset, or another preset) brings fresh rows, so their panels start collapsed.
watch(
  () => models.value,
  () => {
    expanded.clear()
    aliasOpen.clear()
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

// Numbers the user typed are theirs to keep, so ownership is tracked per fact: a price typed into
// the form does not freeze the limits, and vice versa. A row is open to being refilled while it has
// no such data at all, or while the data it shows is what the last lookup wrote.
const catalogLimits = new WeakSet<ModelDefinition>()
const catalogCost = new WeakSet<ModelDefinition>()

const canPrefillLimits = (model: ModelDefinition) =>
  catalogLimits.has(model) || (model.contextWindow === undefined && model.maxTokens === undefined)

const canPrefillCost = (model: ModelDefinition) =>
  catalogCost.has(model) || model.cost === undefined

/**
 * Fills what the catalog knows about a model once its id is committed: its limits, its prices and
 * the modalities it accepts. A model it has never seen gets the form's fallback limits and a zero
 * price, which leaves the request unpriced rather than guessing a rate.
 */
const fillFromCatalog = async (model: ModelDefinition) => {
  const id = model.id.trim()
  const fillLimits = canPrefillLimits(model)
  const fillCost = canPrefillCost(model)

  if (!id || (!fillLimits && !fillCost)) {
    return
  }

  const hints = { providerId: props.providerId, baseUrl: props.baseUrl }
  const [limits, cost, modalities] = await Promise.all([
    lookupModelLimits(id, hints),
    lookupModelCost(id, hints),
    lookupModelModalities(id, hints),
  ])

  // The id may have moved on, or the user may have typed a value, while the catalog was loading.
  if (model.id.trim() !== id) {
    return
  }

  model.modalities = modalities

  if (fillLimits && canPrefillLimits(model)) {
    const filled = limits ?? fallbackModelLimits

    model.contextWindow = filled.context
    model.maxTokens = filled.output
    catalogLimits.add(model)
  }

  if (fillCost && canPrefillCost(model)) {
    model.cost = cost ?? { ...fallbackModelCost }
    catalogCost.add(model)
  }
}

// Lookups queue up and saving waits for the queue, so a form typed in and saved in one motion still
// carries the catalog values: the click that submits blurs the id field, which starts the lookup first.
let pendingPrefill = Promise.resolve()

const prefillModel = (model: ModelDefinition) => {
  pendingPrefill = pendingPrefill.then(() => fillFromCatalog(model))
}

/** The queue save waits for; the parent drains it before building the payload. */
const flushPrefill = () => pendingPrefill

/**
 * Prices for rows that predate this field. The editor calls this when it opens, so a model saved
 * before pricing existed starts with the catalog's rates instead of zeros. Limits are untouched:
 * only a missing price is filled.
 */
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

  model.cost = cost ?? { ...fallbackModelCost }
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

// Whether the model thinks at all is the switch; the group beside it is the stops the chat offers,
// `off` included when the endpoint can be told to stop. Everything unchecked is a model that cannot
// think, which is what hides the chat's effort slider entirely.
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

// The group reports the checked values; order and validity come from the scale, so a stored list is
// always canonical. Unchecked everywhere is the switch being off, not a model that thinks at nothing.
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
  // Kept untrimmed while typing: trimming every keystroke would swallow the space in a two-word
  // label. The parser trims again when the draft is saved.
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

/** A model without a stored price reads as the free fallback, so the fields never show a blank. */
const costOf = (model: ModelDefinition): ModelCostRates => model.cost ?? fallbackModelCost

/** Prices keep their decimals; only a cleared or invalid field becomes the explicit zero. */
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
</script>

<template>
  <div class="space-y-2">
    <div class="flex items-center justify-between gap-2">
      <span class="text-xs font-medium text-foreground">
        {{ $t('settings.providers.form.models') }}
      </span>

      <PButton variant="ghost" @click="addModel">
        {{ $t('settings.providers.form.addModel') }}
      </PButton>
    </div>

    <!-- A row is the model itself: id, name and the way to remove it. Its limits stay folded
         away, behind the arrow, because the catalog usually has them right already. -->
    <div v-for="(model, index) in models" :key="index" class="space-y-1.5">
      <div class="flex items-center gap-2">
        <PButton
          icon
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
          icon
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
        <label class="block">
          <PNumberInput
            :model-value="model.contextWindow"
            :min="1"
            :controls="false"
            thousands
            align="left"
            :placeholder="$t('settings.providers.form.contextWindow')"
            @update:model-value="setLimit(model, 'contextWindow', $event)"
          />
        </label>

        <label class="block">
          <PNumberInput
            :model-value="model.maxTokens"
            :min="1"
            :controls="false"
            thousands
            align="left"
            :placeholder="$t('settings.providers.form.maxTokens')"
            @update:model-value="setLimit(model, 'maxTokens', $event)"
          />
        </label>

        <div class="grid grid-cols-2 gap-2 sm:col-span-2">
          <label v-for="field in costFields" :key="field.key" class="block">
            <span class="mbe-1 block text-xs text-foreground-secondary">
              {{ $t(field.label) }}
            </span>

            <PNumberInput
              :model-value="costOf(model)[field.key]"
              :min="0"
              :step="0.0001"
              :controls="false"
              align="left"
              @update:model-value="setCost(model, field.key, $event)"
            />
          </label>
        </div>

        <div class="flex items-center">
          <PToggle
            :model-value="thinks(model)"
            :aria-label="$t('settings.providers.form.thinking')"
            :active-label="$t('settings.providers.form.thinking')"
            @change="setThinks(model, $event)"
          />
        </div>

        <div class="flex justify-end">
          <PButton size="xs" :disabled="!thinks(model)" @click="toggleAliases(model)">
            {{ $t('settings.providers.form.thinkingAlias') }}
          </PButton>
        </div>

        <div class="sm:col-span-2">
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
