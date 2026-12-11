<script setup lang="ts">
import type { CredentialInfo } from '../../../shared/credentials/credentials.js'
import type {
  ModelProvider,
  ModelProviderListResult,
  ProviderDraft,
  ProviderHeaders,
  ProviderThinkingParams,
  RemoteModel,
  ThinkingParamLevel,
} from '../../../shared/providers/model-provider-schema.js'
import type { Diagnostic } from '@codemirror/lint'
import type { DeepReadonly } from 'vue'
import { computed, nextTick, reactive, ref, watch } from 'vue'
import { isRecord, messageOf } from '../../../shared/core/guards.js'
import {
  defaultImageApiFor,
  isModelImageApi,
  isModelProviderAuth,
  isModelProviderProtocol,
  modelImageApis,
  providerProtocols,
  thinkingParamLevels,
} from '../../../shared/providers/model-provider-schema.js'
import { presetCatalogProviders } from '../../../shared/providers/preset-catalog.js'
import { thinkingFormatPresets } from '../../../shared/providers/thinking-params.js'
import { errorText } from '../../i18n/errors.js'
import { electronApi as api } from '../../ipc/electron-api.js'
import {
  diagnosticsOf,
  formattedJsonOf,
  problemAt,
  problemIn,
  type JsonProblem,
} from '../../settings/json-text.js'
import { normalizeRemoteModels } from '../../settings/model-names.js'
import { imageApiLabel, useProtocolLabel } from '../../settings/protocol-labels.js'
import {
  authLabelKey,
  authValues,
  draftFromPreset,
  draftFromProvider,
  emptyDraft,
} from '../../settings/provider-drafts.js'
import { providerPresetOf, providerPresets } from '../../settings/provider-presets.js'
import { thinkingFormatIdOf, useThinkingFormatOptions } from '../../settings/thinking-params.js'
import CodeEditor from '../editor/CodeEditor.vue'
import ProviderModelRows from './ProviderModelRows.vue'

const props = defineProps<{
  provider: DeepReadonly<ModelProvider> | null
  credential?: CredentialInfo
  keyringAvailable: boolean
  keyringMessage: string
  save: (draft: ProviderDraft) => Promise<void>
}>()
const open = defineModel<boolean>({ required: true })

const { t } = useI18n()

const protocolLabel = useProtocolLabel()
const thinkingFormatOptions = useThinkingFormatOptions()

const draft = ref<ProviderDraft>(emptyDraft())
const presetId = ref('custom')
const removeKey = ref(false)
const saving = ref(false)
const error = ref('')

const modelRows = ref<InstanceType<typeof ProviderModelRows> | null>(null)

const remoteModels = ref<RemoteModel[]>([])
const remoteLoading = ref(false)
const remoteWarning = ref('')
const remoteError = ref('')

// A reset or a changed endpoint invalidates whatever request is still in flight.
let remoteRequest = 0

const clearRemote = () => {
  remoteRequest += 1
  remoteModels.value = []
  remoteWarning.value = ''
  remoteError.value = ''
  remoteLoading.value = false
}

const existingCredential = computed(() => props.credential)
const keyLost = computed(
  () =>
    props.provider?.auth === 'api-key' &&
    Boolean(props.provider.credentialId) &&
    !existingCredential.value,
)

const apiKeyPlaceholder = computed(() => {
  const credential = existingCredential.value

  if (removeKey.value) {
    return t('settings.providers.form.removeKeyPending')
  }

  return credential ? credential.hint : t('settings.providers.form.apiKeyPlaceholder')
})

const savedKeyAction = computed(() =>
  removeKey.value ? t('settings.providers.form.keepKey') : t('settings.providers.form.removeKey'),
)

const protocolOptions = computed(() =>
  providerProtocols.map((value) => ({ value, label: protocolLabel(value) })),
)

const imageApiOptions = computed(() =>
  modelImageApis.map((value) => ({ value, label: imageApiLabel(value) })),
)

/** Only an image model reads the image API, so the field stays out of a provider that has none. */
const hasImageModel = computed(() => draft.value.models.some((model) => model.type === 'image'))

// Locale-independent: vue-i18n reads raw braces as placeholder syntax, so this JSON cannot live in a catalog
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

const headersText = ref('')

// Locale-independent on purpose, same reason as the thinking placeholder
const headersPlaceholder = '{"X-Api-Version": "2024-06-01"}'

const syncHeadersText = () => {
  headersText.value = draft.value.headers ? JSON.stringify(draft.value.headers, null, 2) : ''
}

// Picking "custom" keeps the grid open even while the fields still equal a preset, so the selection
// is the derived match unless the user edits the JSON by hand.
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

// The limits lookup prefers the provider it is named by: a preset whose form id differs hands the
// catalog provider on, and anything else looks itself up, or by host
const catalogHint = computed(() => presetCatalogProviders[presetId.value] ?? presetId.value)

const reset = () => {
  draft.value = props.provider ? draftFromProvider(props.provider) : emptyDraft()
  presetId.value = 'custom'
  removeKey.value = false
  error.value = ''
  customEditing.value = false
  clearRemote()
  syncThinkingParamsText(draft.value.thinkingParams)
  syncHeadersText()
}

watch(
  open,
  (visible) => {
    if (!visible) {
      clearRemote()
      return
    }

    reset()

    void nextTick(() => modelRows.value?.prefillCosts())
  },
  { immediate: true },
)

watch(
  () => [draft.value.baseUrl, draft.value.protocol, draft.value.auth] as const,
  () => clearRemote(),
)

const remoteFailureText = (result: Extract<ModelProviderListResult, { ok: false }>) =>
  t('settings.providers.test.failed', { message: errorText(result.message) })

const fetchRemoteModels = async () => {
  if (!api || remoteLoading.value) {
    return
  }

  // The listing travels the same path a chat would, so it carries the headers as edited, not as saved.
  if (headerIssue.value) {
    remoteError.value = headerIssue.value.error
    return
  }

  const headers = headersOfText()
  const request = ++remoteRequest

  remoteLoading.value = true
  remoteError.value = ''
  remoteWarning.value = ''

  try {
    const result = await api.models.list({
      ...(draft.value.id ? { providerId: draft.value.id } : {}),
      baseUrl: draft.value.baseUrl.trim(),
      protocol: draft.value.protocol,
      auth: draft.value.auth,
      ...(headers ? { headers } : {}),
      ...(draft.value.apiKey ? { apiKey: draft.value.apiKey } : {}),
      ...(removeKey.value ? { removeApiKey: true } : {}),
    })

    if (request !== remoteRequest) {
      return
    }

    if (result.ok) {
      let models: RemoteModel[] = []

      // A listing that already names every model needs no catalog pass at all.
      if (result.models.length > 0) {
        const named = result.models.every((model) => {
          const name = model.name?.trim()

          return Boolean(name) && name !== model.id
        })

        models = named
          ? result.models
          : await normalizeRemoteModels(result.models, {
              providerId: catalogHint.value,
              baseUrl: draft.value.baseUrl.trim(),
            }).catch(() => result.models)
      }

      if (request !== remoteRequest) {
        return
      }

      remoteModels.value = models

      if (models.length === 0) {
        remoteWarning.value = t('settings.providers.form.noModelsFetched')
      }
    } else {
      remoteError.value = remoteFailureText(result)
    }
  } catch (cause) {
    if (request === remoteRequest) {
      remoteError.value = errorText(cause)
    }
  } finally {
    if (request === remoteRequest) {
      remoteLoading.value = false
    }
  }
}

const changeProtocol = (value: unknown) => {
  if (isModelProviderProtocol(value)) {
    const previousDefault = defaultImageApiFor(draft.value.protocol)

    draft.value.protocol = value

    if (!draft.value.imageApi || draft.value.imageApi === previousDefault) {
      draft.value.imageApi = defaultImageApiFor(value)
    }

    // Only the OpenAI-compatible protocol takes thinking parameters; stale ones must not persist
    if (value !== 'openai-completions') {
      draft.value.thinkingParams = undefined
      customEditing.value = false
      syncThinkingParamsText(undefined)
    }
  }
}

const changeImageApi = (value: unknown) => {
  if (isModelImageApi(value)) {
    draft.value.imageApi = value
  }
}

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

const applyPreset = (value: unknown) => {
  if (typeof value !== 'string') {
    return
  }

  if (value === 'custom') {
    presetId.value = value
    draft.value = emptyDraft()
    removeKey.value = false
    customEditing.value = false
    syncThinkingParamsText(undefined)
    syncHeadersText()
    return
  }

  const preset = providerPresetOf(value)

  if (!preset) {
    return
  }

  presetId.value = value
  draft.value = draftFromPreset(preset)
  removeKey.value = false
  customEditing.value = false
  syncThinkingParamsText(draft.value.thinkingParams)
  syncHeadersText()
}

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

const headerIssueOf = (raw: string): JsonProblem | undefined => {
  const text = raw.trim()

  if (!text) {
    return undefined
  }

  let value: unknown

  try {
    value = JSON.parse(text)
  } catch (cause) {
    const message = messageOf(cause)

    return problemAt(raw, t('settings.providers.form.headersJsonInvalid', { message }))
  }

  if (!isRecord(value)) {
    return { error: t('settings.providers.form.headersShapeInvalid'), from: 0, to: raw.length }
  }

  for (const [name, entry] of Object.entries(value)) {
    if (typeof entry !== 'string') {
      return problemIn(raw, name, t('settings.providers.form.headersShapeInvalid'))
    }
  }

  return undefined
}

const headersOfText = (): ProviderHeaders | undefined => {
  const text = headersText.value.trim()

  return text ? (JSON.parse(text) as ProviderHeaders) : undefined
}

// The count follows the text, not the draft, so it stays right mid-edit
const headerIssue = computed(() => headerIssueOf(headersText.value))

const headerDiagnostics = (text: string): Diagnostic[] => diagnosticsOf(headerIssueOf(text))

// The main process owns the rules (shared/providers/model-providers.ts) and rejects with a coded
// error that errorText translates, so the form does not repeat the checks.
const save = async () => {
  saving.value = true
  error.value = ''

  try {
    await modelRows.value?.flushPrefill()

    const thinkingParams = thinkingParamsOfForm()

    if (thinkingParams === null) {
      return
    }

    // The note sits inside the editor, so the save waits for the JSON to parse
    if (headerIssue.value) {
      return
    }

    const headers = headersOfText()

    await props.save({
      ...(props.provider ? { id: props.provider.id } : {}),
      name: draft.value.name,
      baseUrl: draft.value.baseUrl,
      protocol: draft.value.protocol,
      auth: draft.value.auth,
      ...(Object.keys(thinkingParams).length > 0 ? { thinkingParams } : {}),
      ...(draft.value.imageApi && draft.value.imageApi !== defaultImageApiFor(draft.value.protocol)
        ? { imageApi: draft.value.imageApi }
        : {}),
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
    :heading="provider ? t('settings.providers.editTitle') : t('settings.providers.addTitle')"
    :close-on-outside-click="false"
    :close-on-press-escape="!saving"
  >
    <PForm :model="draft" class="space-y-4 -me-1.5">
      <PFormItem v-if="!provider">
        <template #label>
          <span class="text-xs font-medium text-foreground">
            {{ t('settings.providers.form.preset') }}
          </span>
        </template>

        <PSelect
          class="w-full"
          :model-value="presetId"
          :options="presetOptions"
          @update:model-value="applyPreset"
        />
      </PFormItem>

      <PFormItem>
        <template #label>
          <span class="text-xs font-medium text-foreground">
            {{ t('settings.providers.form.name') }}
          </span>
        </template>

        <PInput
          v-model.trim="draft.name"
          :placeholder="t('settings.providers.form.namePlaceholder')"
          autofocus
        />
      </PFormItem>

      <PFormItem>
        <template #label>
          <span class="text-xs font-medium text-foreground">
            {{ t('settings.providers.form.baseUrl') }}
          </span>
        </template>

        <PInput
          v-model.trim="draft.baseUrl"
          :placeholder="t('settings.providers.form.baseUrlPlaceholder')"
          autocomplete="off"
        />
      </PFormItem>

      <PFormItem>
        <template #label>
          <span class="text-xs font-medium text-foreground">
            {{ t('settings.providers.form.protocol') }}
          </span>
        </template>

        <PSelect
          class="w-full"
          :model-value="draft.protocol"
          :options="protocolOptions"
          @update:model-value="changeProtocol"
        />
      </PFormItem>

      <PFormItem>
        <template #label>
          <span class="text-xs font-medium text-foreground">
            {{ t('settings.providers.form.auth') }}
          </span>
        </template>

        <PSelect
          class="w-full"
          :model-value="draft.auth"
          :options="authOptions"
          @update:model-value="changeAuth"
        />
      </PFormItem>

      <PFormItem
        v-if="draft.auth !== 'none'"
        :hint="keyLost ? t('settings.providers.keyLost') : undefined"
        :description="keyringMessage"
      >
        <template #label>
          <span class="text-xs font-medium text-foreground">
            {{ t('settings.providers.form.apiKey') }}
          </span>
        </template>

        <div class="flex items-center gap-2">
          <PInput
            v-model.trim="draft.apiKey"
            password
            :disabled="removeKey || !keyringAvailable"
            :placeholder="apiKeyPlaceholder"
            autocomplete="off"
          />

          <PButton
            v-if="existingCredential"
            icon-only
            variant="ghost"
            class="text-red-900"
            :title="savedKeyAction"
            @click="toggleSavedKey"
          >
            <ITablerClearFormatting />
          </PButton>
        </div>
      </PFormItem>

      <ProviderModelRows
        ref="modelRows"
        v-model="draft.models"
        :provider-id="catalogHint"
        :base-url="draft.baseUrl"
        :remote-models="remoteModels"
        :remote-loading="remoteLoading"
        :remote-warning="remoteWarning"
        :remote-error="remoteError"
        @fetch-models="fetchRemoteModels"
      />

      <PFormItem v-if="draft.protocol === 'openai-completions'">
        <template #label>
          <span class="flex items-center gap-1 text-xs font-medium text-foreground">
            {{ t('settings.providers.form.thinkingFormat') }}

            <InfoHint
              :label="t('settings.providers.form.thinkingFormat')"
              :text="t('settings.providers.form.thinkingFormatHint')"
            />
          </span>
        </template>

        <PSelect
          class="w-full"
          :model-value="thinkingFormatSelection"
          :options="thinkingFormatOptions"
          @update:model-value="changeThinkingFormat"
        />

        <div
          v-if="thinkingFormatSelection === 'custom'"
          class="mbs-1 grid grid-cols-[auto_1fr] items-center gap-2"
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
      </PFormItem>

      <PFormItem v-if="hasImageModel">
        <template #label>
          <span class="flex items-center gap-1 text-xs font-medium text-foreground">
            {{ t('settings.providers.form.imageApi') }}

            <InfoHint
              :label="t('settings.providers.form.imageApi')"
              :text="t('settings.providers.form.imageApiHint')"
            />
          </span>
        </template>

        <PSelect
          class="w-full"
          :model-value="draft.imageApi ?? defaultImageApiFor(draft.protocol)"
          :options="imageApiOptions"
          @update:model-value="changeImageApi"
        />
      </PFormItem>

      <PFormItem>
        <template #label>
          <span class="flex items-center gap-1 text-xs font-medium text-foreground">
            {{ t('settings.providers.form.headers') }}

            <InfoHint
              :label="t('settings.providers.form.headers')"
              :text="t('settings.providers.form.headersStored')"
            />
          </span>
        </template>

        <div class="relative pxd-input--border h-32 overflow-hidden rounded-md bg-background-100">
          <CodeEditor
            v-model="headersText"
            :placeholder="headersPlaceholder"
            :readonly="saving"
            language="json"
            :validate="headerDiagnostics"
            :format-paste="formattedJsonOf"
          />

          <PAlert
            v-if="headerIssue"
            variant="error"
            class="absolute inset-x-1 bottom-1 z-1"
            :text="headerIssue.error"
          />
        </div>
      </PFormItem>

      <PAlert v-if="error" variant="error">{{ error }}</PAlert>
    </PForm>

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
