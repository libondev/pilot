<script setup lang="ts">
import type { ChatThinkingLevel } from '../../../shared/chat/chat.js'
import type {
  ModelDefinition,
  ModelProviderProtocol,
  ModelRole,
  RemoteModel,
  ThinkingLevelAliases,
} from '../../../shared/providers/model-provider-schema.js'
import { isNil } from 'pxd/utils/is'
import { computed, onBeforeUnmount, reactive, watch } from 'vue'
import {
  defaultModelThinkingLevels,
  isChatThinkingLevel,
  modelThinkingLevels,
} from '../../../shared/chat/chat.js'
import {
  catalogRolesOf,
  zeroModelCost,
  type ModelCatalogEntry,
  type ModelCostRates,
} from '../../../shared/providers/model-catalog.js'
import {
  isModelRole,
  modelHasRole,
  modelRoles,
  modelRolesOf,
  modelUsesContextWindow,
  modelUsesMaxTokens,
} from '../../../shared/providers/model-provider-schema.js'
import { electronApi as api } from '../../ipc/electron-api.js'
import { fallbackModelLimits, lookupModelMeta } from '../../settings/model-limits.js'
import { humanizeModelId } from '../../settings/model-names.js'
import { emptyModel } from '../../settings/provider-drafts.js'

const props = defineProps<{
  providerId?: string
  baseUrl: string
  protocol: ModelProviderProtocol
  remoteModels: RemoteModel[]
  remoteLoading: boolean
}>()

const emit = defineEmits<{ fetchModels: [] }>()

const { t } = useI18n()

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
  models.value.push(emptyModel())
}

const removeModel = (index: number) => {
  const [removed] = models.value.splice(index, 1)

  if (!removed) {
    return
  }

  expanded.delete(removed)
  aliasOpen.delete(removed)
}

const toggleIn = <T>(set: Set<T>, value: T) => {
  if (set.has(value)) {
    set.delete(value)
  } else {
    set.add(value)
  }
}

type CatalogField =
  | 'modalities'
  | 'roles'
  | 'contextWindow'
  | 'maxTokens'
  | 'thinkingLevels'
  | 'cost'

// Tracks fields filled with fallbacks after a catalog miss/timeout so a later refresh can complete
// them without overwriting values supplied by the remote listing or edited by the user.
const pendingCatalog = new WeakMap<ModelDefinition, Set<CatalogField>>()

const markEdited = (model: ModelDefinition, field: CatalogField) => {
  const pending = pendingCatalog.get(model)
  if (!pending) {
    return
  }
  pending.delete(field)
  if (pending.size === 0) {
    pendingCatalog.delete(model)
  }
}

const lookupHints = () => ({
  providerId: props.providerId,
  baseUrl: props.baseUrl,
  protocol: props.protocol,
})

const applyCatalogMeta = (
  model: ModelDefinition,
  meta: ModelCatalogEntry,
  fillable: ReadonlySet<CatalogField>,
) => {
  if (fillable.has('modalities') && meta.modalities) {
    model.modalities = {
      input: [...meta.modalities.input],
      output: [...meta.modalities.output],
    }
  }

  if (fillable.has('roles')) {
    const roles = catalogRolesOf(meta)
    if (roles) {
      storeRoles(model, roles)
    }
  }

  if (modelUsesContextWindow(model)) {
    if (fillable.has('contextWindow')) {
      model.contextWindow = meta.context ?? fallbackModelLimits.contextWindow
    }
  } else {
    model.contextWindow = undefined
  }

  if (modelUsesMaxTokens(model)) {
    if (fillable.has('maxTokens')) {
      model.maxTokens = meta.output ?? fallbackModelLimits.maxTokens
    }
  } else {
    model.maxTokens = undefined
  }

  // Remote `/models` wins when present; otherwise use models.dev thinking options, else chat defaults.
  if (fillable.has('thinkingLevels')) {
    const levels =
      meta.thinkingLevels ?? (modelHasRole(model, 'chat') ? defaultModelThinkingLevels : [])

    model.thinkingLevels = levels.length > 0 ? [...levels] : undefined

    if (model.defaultThinkingLevel && !levels.includes(model.defaultThinkingLevel)) {
      model.defaultThinkingLevel = undefined
    }
  }

  if (fillable.has('cost') && meta.cost) {
    model.cost = { ...meta.cost }
  }
}

const fillableFieldsOf = (model: ModelDefinition, hasRemoteRoles: boolean): Set<CatalogField> => {
  const fields = new Set<CatalogField>()
  if (isNil(model.modalities)) {
    fields.add('modalities')
  }
  if (!hasRemoteRoles && isNil(model.roles)) {
    fields.add('roles')
  }
  if (isNil(model.contextWindow)) {
    fields.add('contextWindow')
  }
  if (isNil(model.maxTokens)) {
    fields.add('maxTokens')
  }
  if (isNil(model.thinkingLevels)) {
    fields.add('thinkingLevels')
  }
  if (isNil(model.cost)) {
    fields.add('cost')
  }
  return fields
}

/** The id decides limits, price and modalities, so a fill only completes what the row is missing. */
const fillFromCatalog = async (model: ModelDefinition, hasRemoteRoles: boolean) => {
  const id = model.id.trim()

  if (!id) {
    return
  }

  const meta = await lookupModelMeta(id, lookupHints(), { refreshOnMiss: true })

  // The id may have moved on — or the user may have typed a value — while the catalog loaded.
  if (model.id.trim() !== id) {
    return
  }

  const fillable = fillableFieldsOf(model, hasRemoteRoles)

  if (meta) {
    pendingCatalog.delete(model)

    const currentName = model.name?.trim() ?? ''
    if (meta.name && (!currentName || currentName === id || currentName === humanizeModelId(id))) {
      model.name = meta.name
    }

    applyCatalogMeta(model, meta, fillable)
    return
  }

  if (fillable.size > 0) {
    pendingCatalog.set(model, fillable)
  }

  if (modelUsesContextWindow(model) && fillable.has('contextWindow')) {
    model.contextWindow = fallbackModelLimits.contextWindow
  }
  if (modelUsesMaxTokens(model) && fillable.has('maxTokens')) {
    model.maxTokens = fallbackModelLimits.maxTokens
  }
  if (fillable.has('thinkingLevels')) {
    model.thinkingLevels = modelHasRole(model, 'chat') ? [...defaultModelThinkingLevels] : undefined
  }
}

// Saving waits for the queue, so a model picked and saved in one motion still carries the catalog values.
let pendingPrefill = Promise.resolve()

const enqueuePrefill = (task: () => Promise<void>) => {
  pendingPrefill = pendingPrefill.then(task)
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

/** Applies whatever the listing declares for this id; absent fields are left for the catalog. */
const applyRemoteModel = (model: ModelDefinition, id: string): boolean => {
  const remote = remoteById.value.get(id)

  if (remote?.modalities) {
    model.modalities = {
      input: [...remote.modalities.input],
      output: [...remote.modalities.output],
    }
  }

  const hasRemoteRoles = Boolean(remote?.roles?.length)
  if (hasRemoteRoles) {
    storeRoles(model, remote!.roles!)
  }

  if (remote?.cost) {
    model.cost = { ...remote.cost }
  }

  if (!isNil(remote?.contextWindow) && modelUsesContextWindow(model)) {
    model.contextWindow = remote.contextWindow
  }

  if (!isNil(remote?.maxTokens) && modelUsesMaxTokens(model)) {
    model.maxTokens = remote.maxTokens
  }

  if (remote?.thinkingLevels?.length) {
    model.thinkingLevels = [...remote.thinkingLevels]
    model.thinkingLevelAliases = keptAliases(model.thinkingLevelAliases, remote.thinkingLevels)
  }

  model.defaultThinkingLevel = remote?.defaultThinkingLevel

  return hasRemoteRoles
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
  pendingCatalog.delete(model)

  // The id decides these, so a switch drops everything that described the previous model.
  model.name = nameOf(next.trim())
  delete model.cost
  delete model.contextWindow
  delete model.maxTokens
  delete model.modalities
  model.roles = undefined
  delete model.thinkingLevels
  model.thinkingLevelAliases = undefined
  model.defaultThinkingLevel = undefined

  const hasRemoteRoles = applyRemoteModel(model, next.trim())

  if (model.id.trim()) {
    enqueuePrefill(() => fillFromCatalog(model, hasRemoteRoles))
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

  const meta = await lookupModelMeta(id, lookupHints())

  if (model.id.trim() !== id || !isNil(model.cost) || !meta?.cost) {
    return
  }

  model.cost = { ...meta.cost }
}

const prefillCosts = () => {
  for (const model of models.value) {
    if (model.id.trim() && isNil(model.cost)) {
      enqueuePrefill(() => fillCost(model))
    }
  }
}

let active = true
const backfilling = new WeakSet<ModelDefinition>()

/** Completes rows whose initial lookup missed/timed out before an on-miss refresh landed. */
const backfillFromCatalog = async () => {
  const hints = lookupHints()
  const pending = models.value.filter(
    (model) =>
      model.id.trim() &&
      (pendingCatalog.has(model) || isNil(model.cost)) &&
      !backfilling.has(model),
  )

  await Promise.all(
    pending.map(async (model) => {
      const id = model.id.trim()
      backfilling.add(model)

      try {
        const meta = await lookupModelMeta(id, hints)

        if (!active || !meta) {
          return
        }

        if (
          props.providerId !== hints.providerId ||
          props.baseUrl !== hints.baseUrl ||
          props.protocol !== hints.protocol ||
          !models.value.includes(model) ||
          model.id.trim() !== id
        ) {
          return
        }

        const pendingFields = pendingCatalog.get(model)
        if (pendingFields) {
          pendingCatalog.delete(model)
          applyCatalogMeta(model, meta, pendingFields)
        } else if (isNil(model.cost) && meta.cost) {
          model.cost = { ...meta.cost }
        }
      } finally {
        backfilling.delete(model)
      }
    }),
  )
}

const releaseCatalog = api?.models.onCatalogUpdated(() => {
  void backfillFromCatalog()
})

onBeforeUnmount(() => {
  active = false
  releaseCatalog?.()
})

defineExpose({ flushPrefill, prefillCosts })

// An empty level list means the model cannot think at all, which hides the chat's effort slider.
const thinks = (model: ModelDefinition) => (model.thinkingLevels?.length ?? 0) > 0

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

  markEdited(model, 'thinkingLevels')
  model.thinkingLevels = levels.length > 0 ? levels : undefined
  model.thinkingLevelAliases = keptAliases(model.thinkingLevelAliases, levels)

  // Unchecking the stop a default names leaves that default unreachable, and the parser rejects it
  if (model.defaultThinkingLevel && !levels.includes(model.defaultThinkingLevel)) {
    model.defaultThinkingLevel = undefined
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
  modelThinkingLevels.map((level) => ({
    value: level,
    label: level.charAt(0).toUpperCase() + level.slice(1),
  })),
)

// `null` is what an emptied number field reports; the parser only understands absent or a count.
const finiteNumber = (value: number | null | undefined) =>
  typeof value === 'number' && Number.isFinite(value) ? value : undefined

const setLimit = (
  model: ModelDefinition,
  field: 'contextWindow' | 'maxTokens',
  value: number | null | undefined,
) => {
  const number = finiteNumber(value)

  markEdited(model, field)
  model[field] = number === undefined ? undefined : Math.max(1, Math.floor(number))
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

/** Prices keep their decimals; an edit starts an absent price from zero and a cleared field is explicit zero. */
const setCost = (
  model: ModelDefinition,
  field: keyof ModelCostRates,
  value: number | null | undefined,
) => {
  markEdited(model, 'cost')
  model.cost = {
    ...(model.cost ?? zeroModelCost),
    [field]: Math.max(0, finiteNumber(value) ?? 0),
  }
}

/** Role ids in canonical order, with the default `chat` when none were stored. */
const rolesOf = (model: ModelDefinition): ModelRole[] => {
  const roles = modelRolesOf(model)

  return modelRoles.filter((role) => roles.includes(role))
}

/** The default chat-only shape stays unstored, so `roles` never holds a redundant value. */
const storeRoles = (model: ModelDefinition, roles: readonly ModelRole[]) => {
  const ordered = modelRoles.filter((role) => roles.includes(role))

  model.roles = ordered.some((role) => role !== 'chat') ? ordered : undefined
}

const roleLabelKeys: Record<ModelRole, string> = {
  chat: 'settings.providers.form.roleChat',
  image: 'settings.providers.form.roleImage',
  decision: 'settings.providers.form.roleDecision',
}

/** The last remaining role stays locked so a model always serves at least one purpose. */
const roleOptionsFor = (model: ModelDefinition) => {
  const selected = rolesOf(model)

  return Object.entries(roleLabelKeys).map(([role, labelKey]) => ({
    label: t(labelKey),
    value: role,
    disabled: selected.length === 1 && role === selected[0],
  }))
}

/** PSelect multiple needs a mutable array; role order is canonical. */
const checkedRoles = (model: ModelDefinition): string[] => [...rolesOf(model)]

const setRoles = (model: ModelDefinition, value: unknown) => {
  const selected = Array.isArray(value)
    ? value.filter((entry): entry is ModelRole => isModelRole(entry))
    : []

  if (selected.length > 0) {
    markEdited(model, 'roles')
    storeRoles(model, selected)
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

    <div v-for="(model, index) in models" :key="index" class="not-last:mbe-2 mbs-1">
      <div class="flex items-center gap-2">
        <PButton
          icon-only
          variant="ghost"
          :aria-label="$t('settings.providers.form.toggleLimits')"
          :aria-expanded="expanded.has(model)"
          :title="$t('settings.providers.form.toggleLimits')"
          @click="toggleIn(expanded, model)"
        >
          <ITablerChevronRight
            class="transition-transform motion-reduced:transition-none"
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
          label-class="text-xs text-foreground-secondary"
        >
          <PInputNumber
            :model-value="modelUsesContextWindow(model) ? model.contextWindow : undefined"
            :min="1"
            :controls="false"
            :disabled="!modelUsesContextWindow(model)"
            thousands
            align="left"
            @update:model-value="setLimit(model, 'contextWindow', $event)"
          />
        </PFormItem>

        <PFormItem
          :label="$t('settings.providers.form.maxTokens')"
          label-class="text-xs text-foreground-secondary"
        >
          <PInputNumber
            :model-value="modelUsesMaxTokens(model) ? model.maxTokens : undefined"
            :min="1"
            :controls="false"
            :disabled="!modelUsesMaxTokens(model)"
            thousands
            align="left"
            @update:model-value="setLimit(model, 'maxTokens', $event)"
          />
        </PFormItem>

        <PFormItem
          v-for="field in costFields"
          :key="field.key"
          :label="$t(field.label)"
          label-class="text-xs text-foreground-secondary"
        >
          <PInputNumber
            :model-value="model.cost?.[field.key]"
            :min="0"
            :step="0.0001"
            :controls="false"
            align="left"
            @update:model-value="setCost(model, field.key, $event)"
          />
        </PFormItem>

        <PFormItem
          :label="$t('settings.providers.form.modelRoles')"
          label-class="text-xs text-foreground-secondary"
        >
          <PSelect
            class="w-full"
            multiple
            :model-value="checkedRoles(model)"
            :options="roleOptionsFor(model)"
            :placeholder="$t('settings.providers.form.modelRolesPlaceholder')"
            :aria-label="$t('settings.providers.form.modelRoles')"
            @update:model-value="setRoles(model, $event)"
          />
        </PFormItem>

        <PFormItem
          :label="$t('settings.providers.form.thinkingLevel')"
          label-class="text-xs text-foreground-secondary"
        >
          <div class="flex min-w-0 items-center gap-1">
            <PSelect
              class="min-w-0 flex-1"
              multiple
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
              @update:model-value="toggleIn(aliasOpen, model)"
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

    <div v-if="!models.length" class="provider-model-placeholder h-9" aria-hidden="true" />
  </div>
</template>
