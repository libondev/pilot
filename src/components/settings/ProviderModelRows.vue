<script setup lang="ts">
import type { ChatThinkingLevel } from '../../../shared/chat/chat.js'
import type {
  ModelDefinition,
  ThinkingLevelAliases,
} from '../../../shared/providers/model-provider-schema.js'
import { computed, reactive, watch } from 'vue'
import { isChatThinkingLevel, modelThinkingLevels } from '../../../shared/chat/chat.js'
import { fallbackModelLimits, lookupModelLimits } from '../../settings/model-limits.js'

const props = defineProps<{
  /** The provider the form starts from, as the catalog lookup hint. */
  providerId: string
  /** The endpoint typed into the form, as the catalog lookup hint. */
  baseUrl: string
}>()

// The rows are the draft's own array: rows are added and removed here, and the parent reads the
// result when it builds the ProviderDraft payload.
const models = defineModel<ModelDefinition[]>({ required: true })

const { t } = useI18n()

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
  models.value.push({ id: '', name: '' })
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

// Numbers the user typed are theirs to keep. A row is open to being refilled while it has no limits
// at all, or while the ones it shows are the ones the last lookup wrote.
const catalogOwned = new WeakMap<ModelDefinition, true>()

const canPrefill = (model: ModelDefinition) =>
  catalogOwned.has(model) || (model.contextWindow === undefined && model.maxTokens === undefined)

/**
 * Fills a model's limits once its id is committed. The catalog is the source of truth when it knows
 * the id; a model it has never seen gets the form's fallback instead of an empty field.
 */
const fillLimits = async (model: ModelDefinition) => {
  const id = model.id.trim()

  if (!id || !canPrefill(model)) {
    return
  }

  const limits =
    (await lookupModelLimits(id, { providerId: props.providerId, baseUrl: props.baseUrl })) ??
    fallbackModelLimits

  // The id may have moved on, or the user may have typed a limit, while the catalog was loading.
  if (model.id.trim() !== id || !canPrefill(model)) {
    return
  }

  model.contextWindow = limits.context
  model.maxTokens = limits.output

  // The price comes from the same lookup: a preset or a catalog-known id is priced without the user
  // typing anything, and an unknown model keeps whatever it had
  if (limits.cost) {
    model.cost = {
      input: limits.cost.input ?? 0,
      output: limits.cost.output ?? 0,
      ...(limits.cost.cacheRead === undefined ? {} : { cacheRead: limits.cost.cacheRead }),
    }
  }

  catalogOwned.set(model, true)
}

// Lookups queue up and saving waits for the queue, so a form typed in and saved in one motion still
// carries the limits: the click that submits blurs the id field, which starts the lookup first.
let pendingPrefill = Promise.resolve()

const prefillLimits = (model: ModelDefinition) => {
  pendingPrefill = pendingPrefill.then(() => fillLimits(model))
}

/** The queue save waits for; the parent drains it before building the payload. */
const flushPrefill = () => pendingPrefill

defineExpose({ flushPrefill })

// Whether the model thinks at all is the switch; the group beside it is the stops the chat offers,
// `off` included when the endpoint can be told to stop. Everything unchecked is a model that cannot
// think, which is what hides the chat's effort slider entirely.
const thinks = (model: ModelDefinition) => (model.thinkingLevels?.length ?? 0) > 0

const setThinks = (model: ModelDefinition, value: unknown) => {
  model.thinkingLevels = value === true ? ['off', 'low', 'medium', 'high'] : undefined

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

/**
 * The price per million tokens. Both sides are kept together because half a pair prices nothing —
 * a cleared field becomes 0 rather than dropping the price the other field is half of, and a pair
 * that ends up 0/0 is dropped so an unpriced model stays unpriced.
 */
const setPrice = (
  model: ModelDefinition,
  field: 'input' | 'output',
  value: number | null | undefined,
) => {
  const rate = typeof value === 'number' && Number.isFinite(value) ? Math.max(0, value) : 0
  const next = { ...model.cost, [field]: rate } as { input: number; output: number }
  model.cost = next.input === 0 && next.output === 0 ? undefined : next
}

// `null` is what an emptied number field reports; the parser only understands absent or a count.
const setLimit = (
  model: ModelDefinition,
  field: 'contextWindow' | 'maxTokens',
  value: number | null | undefined,
) => {
  catalogOwned.delete(model)
  model[field] =
    typeof value === 'number' && Number.isFinite(value) ? Math.max(1, Math.floor(value)) : undefined
}
</script>

<template>
  <div class="space-y-2">
    <div class="flex items-center justify-between gap-2">
      <span class="text-xs font-medium text-foreground">
        {{ t('settings.providers.form.models') }}
      </span>

      <PButton variant="ghost" @click="addModel">
        {{ t('settings.providers.form.addModel') }}
      </PButton>
    </div>

    <!-- A row is the model itself: id, name and the way to remove it. Its limits stay folded
         away, behind the arrow, because the catalog usually has them right already. -->
    <div v-for="(model, index) in models" :key="index" class="space-y-1.5">
      <div class="flex items-center gap-2">
        <PButton
          icon
          variant="ghost"
          :aria-label="t('settings.providers.form.toggleLimits')"
          :aria-expanded="expanded.has(model)"
          :title="t('settings.providers.form.toggleLimits')"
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
            :placeholder="t('settings.providers.form.modelId')"
            :aria-label="t('settings.providers.form.modelId')"
            @change="prefillLimits(model)"
          />

          <PInput
            v-model="model.name"
            :placeholder="t('settings.providers.form.modelName')"
            :aria-label="t('settings.providers.form.modelName')"
          />
        </div>

        <PButton
          icon
          variant="ghost"
          class="text-red-900"
          :disabled="models.length === 1"
          :aria-label="t('settings.providers.form.removeModel')"
          :title="t('settings.providers.form.removeModel')"
          @click="removeModel(index)"
        >
          <ITablerTrash />
        </PButton>
      </div>

      <div v-if="expanded.has(model)" class="grid gap-2 pt-1 sm:grid-cols-2 sm:ps-10 sm:pe-10">
        <label class="block">
          <span class="mb-1 block text-xs text-foreground-secondary">
            {{ t('settings.providers.form.contextWindow') }}
          </span>

          <PNumberInput
            :model-value="model.contextWindow"
            :min="1"
            :controls="false"
            thousands
            @update:model-value="setLimit(model, 'contextWindow', $event)"
          />
        </label>

        <label class="block">
          <span class="mb-1 block text-xs text-foreground-secondary">
            {{ t('settings.providers.form.maxTokens') }}
          </span>

          <PNumberInput
            :model-value="model.maxTokens"
            :min="1"
            :controls="false"
            thousands
            @update:model-value="setLimit(model, 'maxTokens', $event)"
          />
        </label>

        <label class="block">
          <span class="mb-1 block text-xs text-foreground-secondary">
            {{ t('settings.providers.form.inputPrice') }}
          </span>

          <PNumberInput
            :model-value="model.cost?.input"
            :min="0"
            :controls="false"
            @update:model-value="setPrice(model, 'input', $event)"
          />
        </label>

        <label class="block">
          <span class="mb-1 block text-xs text-foreground-secondary">
            {{ t('settings.providers.form.outputPrice') }}
          </span>

          <PNumberInput
            :model-value="model.cost?.output"
            :min="0"
            :controls="false"
            @update:model-value="setPrice(model, 'output', $event)"
          />
        </label>

        <div class="flex items-center">
          <PToggle
            :model-value="thinks(model)"
            :aria-label="t('settings.providers.form.thinking')"
            :active-label="t('settings.providers.form.thinking')"
            @change="setThinks(model, $event)"
          />
        </div>

        <div v-if="thinks(model)" class="flex items-center">
          <PButton @click="toggleAliases(model)">
            {{ t('settings.providers.form.thinkingAlias') }}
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
            :aria-label="t('settings.providers.form.thinkingLevels')"
            @update:model-value="setThinkingLevels(model, $event)"
          />

          <div
            v-if="thinks(model) && aliasOpen.has(model)"
            class="mt-1.5 grid grid-cols-[auto_1fr_1fr] items-center gap-x-3 gap-y-1.5"
          >
            <span />

            <span class="text-xs text-foreground-secondary">
              {{ t('settings.providers.form.thinkingLabel') }}
            </span>

            <span class="text-xs text-foreground-secondary">
              {{ t('settings.providers.form.thinkingWire') }}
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
                :placeholder="t('settings.providers.form.thinkingWirePlaceholder')"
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
