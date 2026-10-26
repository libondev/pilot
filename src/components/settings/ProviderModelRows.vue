<script setup lang="ts">
import type { ChatThinkingLevel } from '../../../shared/chat/chat.js'
import type { ModelDefinition } from '../../../shared/providers/model-provider-schema.js'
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

// A replaced draft (reset, or another preset) brings fresh rows, so their panels start collapsed.
watch(
  () => models.value,
  () => expanded.clear(),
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
}

// The group reports the checked values; order and validity come from the scale, so a stored list is
// always canonical. Unchecked everywhere is the switch being off, not a model that thinks at nothing.
const setThinkingLevels = (model: ModelDefinition, value: unknown) => {
  const checked = Array.isArray(value) ? value.filter(isChatThinkingLevel) : []
  const levels = modelThinkingLevels.filter((level) => checked.includes(level))

  model.thinkingLevels = levels.length > 0 ? levels : undefined
}

/** The group's model-value must be a mutable array; the stored list is readonly. */
const checkedLevels = (model: ModelDefinition): string[] => [...(model.thinkingLevels ?? [])]

const thinkingLevelOptions = computed(() =>
  modelThinkingLevels.map((level: ChatThinkingLevel) => ({
    value: level,
    label: t(`chat.effort.${level}`),
  })),
)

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

        <div class="sm:col-span-2">
          <div class="flex flex-wrap items-center justify-between gap-3">
            <div class="flex shrink-0 items-center gap-2">
              <PToggle
                :model-value="thinks(model)"
                :aria-label="t('settings.providers.form.thinking')"
                @change="setThinks(model, $event)"
              />

              <span class="text-xs font-medium text-foreground">
                {{ t('settings.providers.form.thinking') }}
              </span>
            </div>

            <PToggleButtonGroup
              size="xs"
              multiple
              :disabled="!thinks(model)"
              :model-value="checkedLevels(model)"
              :options="thinkingLevelOptions"
              :aria-label="t('settings.providers.form.thinkingLevels')"
              @update:model-value="setThinkingLevels(model, $event)"
            />
          </div>
        </div>
      </div>
    </div>
  </div>
</template>
