<script setup lang="ts">
import type {
  ModelProvider,
  ProviderDraft,
  ProviderHeaders,
  ProviderThinkingParams,
  ThinkingParamLevel,
} from '../../../shared/providers/model-provider-schema.js'
import type { Diagnostic } from '@codemirror/lint'
import type { DeepReadonly } from 'vue'
import { computed, reactive, ref, watch } from 'vue'
import { isRecord } from '../../../shared/core/guards.js'
import {
  isModelProviderAuth,
  isModelProviderProtocol,
  providerProtocols,
  thinkingParamLevels,
} from '../../../shared/providers/model-provider-schema.js'
import { presetCatalogProviders } from '../../../shared/providers/preset-catalog.js'
import { thinkingFormatPresets } from '../../../shared/providers/thinking-params.js'
import {
  credentialAvailability,
  credentialOf,
  saveModelProvider,
  useKeyringMessage,
} from '../../composables/use-model-providers.js'
import { errorText } from '../../i18n/errors.js'
import { prettyJson } from '../../settings/json-text.js'
import { useProtocolLabel } from '../../settings/protocol-labels.js'
import {
  authLabelKey,
  authValues,
  draftFromPreset,
  draftFromProvider,
  emptyDraft,
} from '../../settings/provider-drafts.js'
import { loadProviderPreset, providerPresets } from '../../settings/provider-presets.js'
import { thinkingFormatIdOf, useThinkingFormatOptions } from '../../settings/thinking-params.js'
import CodeEditor from '../editor/CodeEditor.vue'
import ProviderModelRows from './ProviderModelRows.vue'

const props = defineProps<{ provider: DeepReadonly<ModelProvider> | null }>()
const open = defineModel<boolean>({ required: true })

const { t } = useI18n()

const protocolLabel = useProtocolLabel()
const thinkingFormatOptions = useThinkingFormatOptions()

const draft = ref<ProviderDraft>(emptyDraft())
const presetId = ref('custom')
const removeKey = ref(false)
const saving = ref(false)
const error = ref('')

// The rows editor owns the model list and its catalog prefill; save drains its lookup queue first.
const modelRows = ref<InstanceType<typeof ProviderModelRows> | null>(null)

const existingCredential = computed(() =>
  props.provider ? credentialOf(props.provider) : undefined,
)
const keyLost = computed(
  () =>
    props.provider?.auth === 'api-key' &&
    Boolean(props.provider.credentialId) &&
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
  minimal: '',
  low: '',
  medium: '',
  high: '',
  xhigh: '',
  max: '',
})

// JSON while editing; it becomes `headers` only when the draft is saved, so a half-typed map is kept
const headersText = ref('')
// Folded away unless the provider already carries headers, because most endpoints need none
const headersOpen = ref(false)

// PCollapse is heading-sized by default (1.5rem/600); the trigger sits among 12px form labels
const headersStyle = {
  '--collapse-padding': '0.5rem',
  '--collapse-font-size': '0.75rem',
  '--collapse-font-weight': '500',
}

// Locale-independent on purpose: it is the JSON shape itself, not prose
const headersPlaceholder = '{"X-Api-Version": "2024-06-01"}'

const syncHeadersText = () => {
  headersText.value = draft.value.headers ? JSON.stringify(draft.value.headers, null, 2) : ''
  headersOpen.value = Boolean(draft.value.headers)
}

// Picking "custom" has to keep the grid open even while the fields still equal a preset, so the
// selection is the derived match unless the user is editing the JSON by hand.
const customEditing = ref(false)

const thinkingFormatSelection = computed(() => {
  if (customEditing.value) {
    return 'custom'
  }

  const params: ProviderThinkingParams = {}

  for (const level of thinkingParamLevels) {
    const text = thinkingParamsText[level].trim()

    if (!text) {
      continue
    }

    try {
      const parsed: unknown = JSON.parse(text)

      if (isRecord(parsed)) {
        params[level] = parsed
      }
    } catch {
      // A half-typed value cannot match a preset; the JSON error surfaces again on save
    }
  }

  return thinkingFormatIdOf(params)
})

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

// The limits lookup prefers the provider it is named by, so a preset whose form id differs from its
// catalog provider hands the catalog one on; anything else looks itself up, or by host
const catalogHint = computed(() => presetCatalogProviders[presetId.value] ?? presetId.value)

const keyringMessage = useKeyringMessage()

const reset = () => {
  draft.value = props.provider ? draftFromProvider(props.provider) : emptyDraft()
  presetId.value = 'custom'
  removeKey.value = false
  error.value = ''
  customEditing.value = false
  syncThinkingParamsText(draft.value.thinkingParams)
  syncHeadersText()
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
      customEditing.value = false
      syncThinkingParamsText(undefined)
    }
  }
}

// The select is the form's state, derived from the fields: a switch fills its per-level parameters,
// auto-detect empties them, and custom opens the fields for hand-editing as they are
const changeThinkingFormat = (value: unknown) => {
  if (typeof value !== 'string') {
    return
  }

  if (value === 'auto') {
    customEditing.value = false
    syncThinkingParamsText(undefined)
    return
  }

  if (value === 'custom') {
    customEditing.value = true
    return
  }

  const preset = thinkingFormatPresets.find((entry) => entry.id === value)

  if (!preset) {
    return
  }

  customEditing.value = false
  syncThinkingParamsText(preset.params)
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

const applyPreset = async (value: unknown) => {
  if (typeof value !== 'string') {
    return
  }

  presetId.value = value

  if (value === 'custom') {
    draft.value = emptyDraft()
    removeKey.value = false
    customEditing.value = false
    syncThinkingParamsText(undefined)
    syncHeadersText()
    return
  }

  const preset = await loadProviderPreset(value)

  if (!preset || presetId.value !== value) {
    return
  }

  draft.value = draftFromPreset(preset)
  removeKey.value = false
  customEditing.value = false
  syncThinkingParamsText(draft.value.thinkingParams)
  syncHeadersText()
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
      error.value = t('settings.providers.form.thinkingParamsInvalid', { level })
      return null
    }

    params[level] = parsed
  }

  return params
}

/** Where an editor underline goes: the JSON offset, or the key whose value is not a string. */
type HeaderIssue = { error: string; from: number; to: number }

const headerIssueOf = (raw: string): HeaderIssue | undefined => {
  const text = raw.trim()

  if (!text) {
    return undefined
  }

  let value: unknown

  try {
    value = JSON.parse(text)
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : String(cause)
    const reported = /position (\d+)/.exec(message)
    const from = Math.min(reported ? Number(reported[1]) : 0, raw.length)

    return {
      error: t('settings.providers.form.headersJsonInvalid', { message }),
      from,
      to: Math.min(from + 1, raw.length),
    }
  }

  if (!isRecord(value)) {
    return { error: t('settings.providers.form.headersShapeInvalid'), from: 0, to: raw.length }
  }

  for (const [name, entry] of Object.entries(value)) {
    if (typeof entry !== 'string') {
      const from = Math.max(raw.indexOf(name), 0)

      return {
        error: t('settings.providers.form.headersShapeInvalid'),
        from,
        to: Math.min(from + name.length, raw.length),
      }
    }
  }

  return undefined
}

const headersOfText = (): ProviderHeaders | undefined => {
  const text = headersText.value.trim()

  return text ? (JSON.parse(text) as ProviderHeaders) : undefined
}

// Recomputed per keystroke: the map is small, and the count has to follow the text, not the draft
const headerIssue = computed(() => headerIssueOf(headersText.value))
const headerCount = computed(() =>
  headerIssue.value ? 0 : Object.keys(headersOfText() ?? {}).length,
)

const headerDiagnostics = (text: string): Diagnostic[] => {
  const issue = headerIssueOf(text)

  return issue ? [{ from: issue.from, to: issue.to, message: issue.error, severity: 'error' }] : []
}

const formatHeadersPaste = (raw: string) => {
  const formatted = prettyJson(raw)

  return 'text' in formatted ? formatted.text : undefined
}

// The main process owns the rules (shared/providers/model-providers.ts) and rejects with a coded error, which
// errorText translates, so the form does not repeat the checks.
const save = async () => {
  saving.value = true
  error.value = ''

  try {
    await modelRows.value?.flushPrefill()

    const thinkingParams = thinkingParamsOfForm()

    if (thinkingParams === null) {
      return
    }

    // The note sits inside the editor, so a collapsed section has to open for it to be read
    if (headerIssue.value) {
      headersOpen.value = true
      return
    }

    const headers = headersOfText()

    await saveModelProvider({
      ...(props.provider ? { id: props.provider.id } : {}),
      name: draft.value.name,
      baseUrl: draft.value.baseUrl,
      protocol: draft.value.protocol,
      auth: draft.value.auth,
      ...(Object.keys(thinkingParams).length > 0 ? { thinkingParams } : {}),
      ...(headers ? { headers } : {}),
      ...(draft.value.disabled === true ? { disabled: true } : {}),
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
    closeable
    width="36rem"
    content-class="scrollbar-gutter-stable"
    :title="provider ? t('settings.providers.editTitle') : t('settings.providers.addTitle')"
    :close-on-click-overlay="false"
    :close-on-press-escape="!saving"
  >
    <div class="space-y-4 -me-1.5">
      <label v-if="!provider" class="block">
        <span class="mbe-1.5 block text-xs font-medium text-foreground">
          {{ t('settings.providers.form.preset') }}
        </span>

        <PSelect
          class="w-full"
          :model-value="presetId"
          :options="presetOptions"
          @update:model-value="applyPreset"
        />
      </label>

      <label class="block">
        <span class="mbe-1.5 block text-xs font-medium text-foreground">
          {{ t('settings.providers.form.name') }}
        </span>

        <PInput
          v-model.trim="draft.name"
          :placeholder="t('settings.providers.form.namePlaceholder')"
          autofocus
        />
      </label>

      <label class="block">
        <span class="mbe-1.5 block text-xs font-medium text-foreground">
          {{ t('settings.providers.form.baseUrl') }}
        </span>

        <PInput
          v-model.trim="draft.baseUrl"
          :placeholder="t('settings.providers.form.baseUrlPlaceholder')"
          autocomplete="off"
        />
      </label>

      <label class="block">
        <span class="mbe-1.5 block text-xs font-medium text-foreground">
          {{ t('settings.providers.form.protocol') }}
        </span>

        <PSelect
          class="w-full"
          :model-value="draft.protocol"
          :options="protocolOptions"
          @update:model-value="changeProtocol"
        />
      </label>

      <label class="block">
        <span class="mbe-1.5 block text-xs font-medium text-foreground">
          {{ t('settings.providers.form.auth') }}
        </span>

        <PSelect
          class="w-full"
          :model-value="draft.auth"
          :options="authOptions"
          @update:model-value="changeAuth"
        />
      </label>

      <div v-if="draft.auth !== 'none'" class="space-y-1.5">
        <div class="flex items-center justify-between gap-2">
          <span class="text-xs font-medium text-foreground">
            {{ t('settings.providers.form.apiKey') }}
          </span>

          <span v-if="keyLost" class="truncate text-xs text-foreground-secondary">
            {{ t('settings.providers.keyLost') }}
          </span>
        </div>

        <div class="flex items-center gap-2">
          <PInput
            v-model.trim="draft.apiKey"
            password
            :disabled="removeKey || !credentialAvailability.available"
            :placeholder="apiKeyPlaceholder"
            autocomplete="off"
          />

          <PButton
            v-if="existingCredential"
            icon
            variant="ghost"
            class="text-red-900"
            :title="savedKeyAction"
            @click="toggleSavedKey"
          >
            <ITablerClearFormatting />
          </PButton>
        </div>

        <p v-if="keyringMessage" class="text-xs text-foreground-secondary">{{ keyringMessage }}</p>
      </div>

      <ProviderModelRows
        ref="modelRows"
        v-model="draft.models"
        :provider-id="catalogHint"
        :base-url="draft.baseUrl"
      />

      <div v-if="draft.protocol === 'openai-completions'">
        <label class="block">
          <span class="mbe-1.5 flex items-center gap-2 text-xs font-medium text-foreground">
            {{ t('settings.providers.form.thinkingFormat') }}

            <InfoHint
              :label="t('settings.providers.form.thinkingFormat')"
              :text="t('settings.providers.form.thinkingFormatHint')"
            />
          </span>

          <PSelect
            class="w-full"
            :model-value="thinkingFormatSelection"
            :options="thinkingFormatOptions"
            @update:model-value="changeThinkingFormat"
          />
        </label>

        <div
          v-if="thinkingFormatSelection === 'custom'"
          class="mbs-2 grid grid-cols-[auto_1fr] items-center gap-x-3 gap-y-2"
        >
          <template v-for="level in thinkingParamLevels" :key="level">
            <span class="text-xs capitalize text-foreground-secondary">
              {{ level }}
            </span>

            <PInput
              v-model.trim="thinkingParamsText[level]"
              :placeholder="level === 'off' ? thinkingParamsPlaceholder : ''"
              autocomplete="off"
            />
          </template>
        </div>
      </div>

      <PCollapse
        class="border-t"
        :style="headersStyle"
        :expand="headersOpen"
        @toggle="headersOpen = !headersOpen"
      >
        <template #title>
          <span class="ps-1 me-2">{{ t('settings.providers.form.headers') }}</span>

          <PBadge v-if="headerCount" variant="gray-subtle">
            {{ headerCount }}
          </PBadge>
        </template>

        <div class="space-y-2 pbe-3 px-1">
          <div class="flex items-center gap-2 text-xs text-foreground-secondary">
            {{ t('settings.providers.form.headersHint') }}

            <InfoHint
              :label="t('settings.providers.form.headers')"
              :text="t('settings.providers.form.headersStored')"
            />
          </div>

          <div class="relative pxd-input--border h-60 overflow-hidden rounded-md bg-background-100">
            <CodeEditor
              v-model="headersText"
              :placeholder="headersPlaceholder"
              :readonly="saving"
              language="json"
              :validate="headerDiagnostics"
              :format-paste="formatHeadersPaste"
            />

            <PNote
              v-if="headerIssue"
              variant="error"
              class="absolute inset-x-1 bottom-1 z-1"
              :text="headerIssue.error"
            />
          </div>
        </div>
      </PCollapse>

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
