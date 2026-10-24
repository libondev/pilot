<script setup lang="ts">
import type {
  ModelDefinition,
  ProviderDraft,
  ProviderThinkingParams,
  ThinkingParamLevel,
} from '../../../shared/providers/model-provider-schema.js'
import type { ProviderSource } from '../../settings/provider-drafts.js'
import { computed, reactive, ref, watch } from 'vue'
import { isRecord } from '../../../shared/core/guards.js'
import {
  isModelProviderAuth,
  isModelProviderProtocol,
  providerProtocols,
  thinkingParamLevels,
} from '../../../shared/providers/model-provider-schema.js'
import { thinkingSwitchPresets } from '../../../shared/providers/thinking-params.js'
import {
  credentialAvailability,
  credentialOf,
  saveModelProvider,
  useKeyringMessage,
} from '../../composables/use-model-providers.js'
import { errorText } from '../../i18n/errors.js'
import { fallbackModelLimits, lookupModelLimits } from '../../settings/model-limits.js'
import { useProtocolLabel } from '../../settings/protocol-labels.js'
import {
  authLabelKey,
  authValues,
  draftFromPreset,
  draftFromProvider,
  emptyDraft,
} from '../../settings/provider-drafts.js'
import { providerPresets } from '../../settings/provider-presets.js'
import { useThinkingSwitchOptions } from '../../settings/thinking-params.js'

const props = defineProps<{ provider: ProviderSource | null }>()
const open = defineModel<boolean>({ required: true })

const { t } = useI18n()

const protocolLabel = useProtocolLabel()
const thinkingSwitchOptions = useThinkingSwitchOptions()

const draft = ref<ProviderDraft>(emptyDraft())
const presetId = ref('custom')
const removeKey = ref(false)
const saving = ref(false)
const error = ref('')

// Which rows have their limits open. Collapsed is the default because most models need no change,
// and the catalog has already filled in a sane pair by the time the row is opened.
const expanded = reactive(new Set<ModelDefinition>())

const existingCredential = computed(() =>
  props.provider ? credentialOf(props.provider) : undefined,
)
const keyLost = computed(
  () =>
    props.provider?.auth === 'api-key' &&
    Boolean(props.provider.credential) &&
    !existingCredential.value,
)

// The field also records what is stored: the hint of the saved key sits where a new key would be
// typed, so the label row carries no text beside it.
const apiKeyPlaceholder = computed(() => {
  const credential = existingCredential.value

  if (removeKey.value) {
    return t('settings.providers.form.removeKeyPending')
  }

  return credential ? credential.hint : t('settings.providers.form.apiKeyPlaceholder')
})

// One control, two states: the row reads as a removal until it is pressed, then offers the way back.
const savedKeyAction = computed(() =>
  removeKey.value ? t('settings.providers.form.keepKey') : t('settings.providers.form.removeKey'),
)

const protocolOptions = computed(() =>
  providerProtocols.map((value) => ({ value, label: protocolLabel(value) })),
)

// Locale-independent on purpose: it is the JSON shape itself, which the catalogs cannot hold —
// vue-i18n reads raw braces as placeholder syntax
const thinkingParamsPlaceholder = '{"thinking":{"type":"disabled"}}'

// JSON strings while editing; they are parsed into `thinkingParams` only when the draft is saved
const thinkingParamsText = reactive<Record<ThinkingParamLevel, string>>({
  off: '',
  low: '',
  medium: '',
  high: '',
})

const quickSwitch = ref('')

const syncThinkingParamsText = (params: ProviderThinkingParams | undefined) => {
  for (const level of thinkingParamLevels) {
    thinkingParamsText[level] = params?.[level] ? JSON.stringify(params[level]) : ''
  }
}

const authOptions = computed(() =>
  authValues.map((value) => ({ value, label: t(authLabelKey(value)) })),
)

const presetOptions = computed(() => [
  { value: 'custom', label: t('settings.providers.form.presetCustom') },
  ...providerPresets.map((preset) => ({ value: preset.id, label: preset.name })),
])

const keyringMessage = useKeyringMessage()

const reset = () => {
  draft.value = props.provider ? draftFromProvider(props.provider) : emptyDraft()
  presetId.value = 'custom'
  removeKey.value = false
  error.value = ''
  expanded.clear()
  quickSwitch.value = ''
  syncThinkingParamsText(draft.value.thinkingParams)
}

watch(
  open,
  (visible) => {
    if (visible) {
      reset()
    }
  },
  { immediate: true },
)

const changeProtocol = (value: unknown) => {
  if (isModelProviderProtocol(value)) {
    draft.value.protocol = value

    // Only the OpenAI-compatible protocol takes thinking parameters; stale ones must not persist
    if (value !== 'openai-completions') {
      draft.value.thinkingParams = undefined
      quickSwitch.value = ''
      syncThinkingParamsText(undefined)
    }
  }
}

// The select is an action, not a state: picking a switch fills the four fields, Clear empties them
const applyThinkingSwitch = (value: unknown) => {
  quickSwitch.value = typeof value === 'string' ? value : ''

  if (quickSwitch.value === '') {
    syncThinkingParamsText(undefined)
    return
  }

  const preset = thinkingSwitchPresets.find((entry) => entry.id === quickSwitch.value)
  syncThinkingParamsText(preset?.params)
}

const changeAuth = (value: unknown) => {
  if (!isModelProviderAuth(value)) {
    return
  }

  draft.value.auth = value

  if (value === 'none') {
    draft.value.apiKey = ''
    removeKey.value = false
  }
}

const applyPreset = (value: unknown) => {
  if (typeof value !== 'string') {
    return
  }

  presetId.value = value

  if (value === 'custom') {
    draft.value = emptyDraft()
    removeKey.value = false
    quickSwitch.value = ''
    syncThinkingParamsText(undefined)
    return
  }

  const preset = providerPresets.find((entry) => entry.id === value)

  if (!preset) {
    return
  }

  draft.value = draftFromPreset(preset)
  removeKey.value = false
  quickSwitch.value = ''
  syncThinkingParamsText(draft.value.thinkingParams)
}

const addModel = () => {
  draft.value.models.push({ id: '', name: '' })
}

const removeModel = (index: number) => {
  if (draft.value.models.length > 1) {
    const [removed] = draft.value.models.splice(index, 1)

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
    (await lookupModelLimits(id, { providerId: presetId.value, baseUrl: draft.value.baseUrl })) ??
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

// The presets mark the models they know; this is the only way to mark a custom one, and the chat
// reads it to decide whether to offer a thinking level at all.
const setReasoning = (model: ModelDefinition, value: unknown) => {
  model.reasoning = Boolean(value)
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

// One control, two states: the row reads as a removal until it is pressed, then offers the way back,
// which is why the pending text and the label are the only things that change.
const toggleSavedKey = () => {
  removeKey.value = !removeKey.value

  if (removeKey.value) {
    draft.value.apiKey = ''
  }
}

// Null means a field does not parse; the caller already put the message in `error`
const thinkingParamsOfForm = (): ProviderThinkingParams | null => {
  const params: ProviderThinkingParams = {}

  for (const level of thinkingParamLevels) {
    const text = thinkingParamsText[level].trim()

    if (!text) {
      continue
    }

    let parsed: unknown

    try {
      parsed = JSON.parse(text)
    } catch {
      parsed = undefined
    }

    if (!isRecord(parsed) || Object.keys(parsed).length === 0) {
      error.value = t('settings.providers.form.thinkingParamsInvalid', {
        level: t(`chat.effort.${level}`),
      })
      return null
    }

    params[level] = parsed
  }

  return params
}

// The main process owns the rules (shared/providers/model-providers.ts) and rejects with a coded error, which
// errorText translates, so the form does not repeat the checks.
const save = async () => {
  saving.value = true
  error.value = ''

  try {
    await pendingPrefill

    const thinkingParams = thinkingParamsOfForm()

    if (thinkingParams === null) {
      return
    }

    await saveModelProvider({
      ...(props.provider ? { id: props.provider.id } : {}),
      name: draft.value.name,
      baseUrl: draft.value.baseUrl,
      protocol: draft.value.protocol,
      auth: draft.value.auth,
      ...(Object.keys(thinkingParams).length > 0 ? { thinkingParams } : {}),
      models: draft.value.models,
      ...(draft.value.auth === 'api-key' && !removeKey.value && draft.value.apiKey
        ? { apiKey: draft.value.apiKey }
        : {}),
      ...(draft.value.auth === 'api-key' && removeKey.value ? { removeApiKey: true } : {}),
    })

    open.value = false
  } catch (cause) {
    error.value = errorText(cause)
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <PModal
    v-model="open"
    :title="provider ? t('settings.providers.editTitle') : t('settings.providers.addTitle')"
    :subtitle="t('settings.providers.form.subtitle')"
    width="36rem"
    closeable
    :close-on-click-overlay="!saving"
    :close-on-press-escape="!saving"
  >
    <div class="space-y-4">
      <label v-if="!provider" class="block">
        <span class="mb-1.5 block text-xs font-medium text-foreground">
          {{ t('settings.providers.form.preset') }}
        </span>

        <PSelect
          class="w-full"
          :model-value="presetId"
          :options="presetOptions"
          @update:model-value="applyPreset"
        />

        <span class="mt-1 block text-xs text-foreground-secondary">
          {{ t('settings.providers.form.presetHint') }}
        </span>
      </label>

      <label class="block">
        <span class="mb-1.5 block text-xs font-medium text-foreground">
          {{ t('settings.providers.form.name') }}
        </span>

        <PInput
          v-model="draft.name"
          :placeholder="t('settings.providers.form.namePlaceholder')"
          autofocus
        />
      </label>

      <label class="block">
        <span class="mb-1.5 block text-xs font-medium text-foreground">
          {{ t('settings.providers.form.baseUrl') }}
        </span>

        <PInput
          v-model="draft.baseUrl"
          :placeholder="t('settings.providers.form.baseUrlPlaceholder')"
          autocomplete="off"
        />
      </label>

      <label class="block">
        <span class="mb-1.5 block text-xs font-medium text-foreground">
          {{ t('settings.providers.form.protocol') }}
        </span>

        <PSelect
          class="w-full"
          :model-value="draft.protocol"
          :options="protocolOptions"
          @update:model-value="changeProtocol"
        />
      </label>

      <div v-if="draft.protocol === 'openai-completions'">
        <div class="flex items-center justify-between gap-2">
          <span class="text-xs font-medium text-foreground">
            {{ t('settings.providers.form.thinkingParams') }}
          </span>

          <PSelect
            class="w-60"
            :model-value="quickSwitch"
            :options="thinkingSwitchOptions"
            @update:model-value="applyThinkingSwitch"
          />
        </div>

        <p class="mt-1 text-xs text-foreground-secondary">
          {{ t('settings.providers.form.thinkingParamsHint') }}
        </p>

        <div class="mt-2 grid grid-cols-[auto_1fr] items-center gap-x-3 gap-y-2">
          <template v-for="level in thinkingParamLevels" :key="level">
            <span class="text-xs text-foreground-secondary">{{ t(`chat.effort.${level}`) }}</span>

            <PInput
              v-model="thinkingParamsText[level]"
              :placeholder="level === 'off' ? thinkingParamsPlaceholder : ''"
              autocomplete="off"
            />
          </template>
        </div>
      </div>

      <label class="block">
        <span class="mb-1.5 block text-xs font-medium text-foreground">
          {{ t('settings.providers.form.auth') }}
        </span>

        <PSelect
          class="w-full"
          :model-value="draft.auth"
          :options="authOptions"
          @update:model-value="changeAuth"
        />
      </label>

      <p v-if="draft.auth === 'none'" class="text-xs text-foreground-secondary">
        {{ t('settings.providers.form.keylessHint') }}
      </p>

      <div v-else class="space-y-1.5">
        <div class="flex items-start justify-between gap-2">
          <span class="text-xs font-medium text-foreground">
            {{ t('settings.providers.form.apiKey') }}
          </span>

          <div class="flex min-w-0 items-center gap-2">
            <span v-if="keyLost" class="truncate text-xs text-foreground-secondary">
              {{ t('settings.providers.keyLost') }}
            </span>

            <PButton v-if="existingCredential" variant="ghost" @click="toggleSavedKey">
              {{ savedKeyAction }}
            </PButton>
          </div>
        </div>

        <PInput
          v-model="draft.apiKey"
          password
          :disabled="removeKey || !credentialAvailability.available"
          :placeholder="apiKeyPlaceholder"
          autocomplete="off"
        />

        <p v-if="keyringMessage" class="text-xs text-foreground-secondary">{{ keyringMessage }}</p>
      </div>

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
        <div v-for="(model, index) in draft.models" :key="index" class="space-y-1.5">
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
              :disabled="draft.models.length === 1"
              :aria-label="t('settings.providers.form.removeModel')"
              :title="t('settings.providers.form.removeModel')"
              @click="removeModel(index)"
            >
              <ITablerTrash />
            </PButton>
          </div>

          <!-- The panel sits under the row and lines up with the fields above it, so it reads as
               part of the same model rather than as another list. -->
          <div v-if="expanded.has(model)" class="grid gap-2 pt-1 sm:grid-cols-2 sm:ps-10">
            <label class="block">
              <span class="mb-1 block text-xs text-foreground-secondary">
                {{ t('settings.providers.form.contextWindow') }}
              </span>

              <PNumberInput
                :model-value="model.contextWindow ?? null"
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
                :model-value="model.maxTokens ?? null"
                :min="1"
                :controls="false"
                thousands
                @update:model-value="setLimit(model, 'maxTokens', $event)"
              />
            </label>

            <div class="flex items-center justify-between gap-2 sm:col-span-2">
              <div class="min-w-0">
                <span class="block text-xs text-foreground-secondary">
                  {{ t('settings.providers.form.reasoning') }}
                </span>

                <span class="block text-xs text-foreground-secondary">
                  {{ t('settings.providers.form.reasoningHint') }}
                </span>
              </div>

              <PToggle
                :model-value="model.reasoning ?? false"
                :aria-label="t('settings.providers.form.reasoning')"
                @change="setReasoning(model, $event)"
              />
            </div>
          </div>
        </div>
      </div>

      <PNote v-if="error" variant="error">{{ error }}</PNote>
    </div>

    <template #footer>
      <PButton :disabled="saving" @click="open = false">
        {{ t('settings.providers.cancel') }}
      </PButton>

      <PButton variant="primary" :loading="saving" @click="save">
        {{ provider ? t('settings.providers.save') : t('settings.providers.add') }}
      </PButton>
    </template>
  </PModal>
</template>
