<script setup lang="ts">
import type { CredentialInfo } from '../../../shared/credentials/credentials.js'
import type {
  ModelProvider,
  ModelProviderListResult,
  ProviderDraft,
  ProviderHeaders,
  RemoteModel,
} from '../../../shared/providers/model-provider-schema.js'
import type { Diagnostic } from '@codemirror/lint'
import type { DeepReadonly } from 'vue'
import { useMessage } from 'pxd/composables/use-message'
import { computed, nextTick, ref, shallowRef, watch } from 'vue'
import { isRecord, messageOf } from '../../../shared/core/guards.js'
import { catalogProviderHintOf } from '../../../shared/providers/model-catalog.js'
import {
  defaultDecisionApiFor,
  defaultImageApiFor,
  isModelDecisionApi,
  isModelImageApi,
  isModelProviderAuth,
  isModelProviderProtocol,
  modelDecisionApis,
  modelHasRole,
  modelImageApis,
  providerProtocols,
} from '../../../shared/providers/model-provider-schema.js'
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
import {
  decisionApiLabel,
  imageApiLabel,
  useProtocolLabel,
} from '../../settings/protocol-labels.js'
import {
  authLabelKey,
  authValues,
  draftFromPreset,
  draftFromProvider,
  emptyDraft,
} from '../../settings/provider-drafts.js'
import { providerPresetOf, providerPresets } from '../../settings/provider-presets.js'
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
const showMessage = useMessage

const draft = ref<ProviderDraft>(emptyDraft())
const presetId = shallowRef('custom')
const removeKey = shallowRef(false)
const saving = shallowRef(false)

const modelRows = shallowRef<InstanceType<typeof ProviderModelRows> | null>(null)

const remoteModels = shallowRef<RemoteModel[]>([])
const remoteLoading = shallowRef(false)

// A reset or a changed endpoint invalidates whatever request is still in flight.
let remoteRequest = 0

const clearRemote = () => {
  remoteRequest += 1
  remoteModels.value = []
  remoteLoading.value = false
}

const existingCredential = computed(() => props.credential)
const savedKeyInUse = computed(() => Boolean(existingCredential.value) && !removeKey.value)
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

const decisionApiOptions = computed(() =>
  modelDecisionApis.map((value) => ({ value, label: decisionApiLabel(value) })),
)

/** Only an image model reads the image API, so the field stays out of a provider that has none. */
const hasImageModel = computed(() =>
  draft.value.models.some((model) => modelHasRole(model, 'image')),
)

const hasDecisionModel = computed(() =>
  draft.value.models.some((model) => modelHasRole(model, 'decision')),
)

const headersText = shallowRef('')

let keyAutoFetched = false

// Locale-independent on purpose, same reason as the thinking placeholder
const headersPlaceholder = '{"X-Api-Version": "2024-06-01"}'

const syncHeadersText = () => {
  headersText.value = draft.value.headers ? JSON.stringify(draft.value.headers, null, 2) : ''
}

const authOptions = computed(() =>
  authValues.map((value) => ({ value, label: t(authLabelKey(value)) })),
)

const presetOptions = computed(() => [
  { value: 'custom', label: t('settings.providers.form.presetCustom') },
  ...providerPresets.map((preset) => ({ value: preset.id, label: preset.name })),
])

const catalogHint = computed(() =>
  catalogProviderHintOf({
    presetId: presetId.value,
    providerId: props.provider?.id,
    baseUrl: draft.value.baseUrl,
    protocol: draft.value.protocol,
  }),
)

const reset = () => {
  draft.value = props.provider ? draftFromProvider(props.provider) : emptyDraft()
  presetId.value = 'custom'
  removeKey.value = false
  keyAutoFetched = false
  clearRemote()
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

    const providerId = props.provider?.id

    // Runs after the endpoint watcher flushes for the reset draft so it does not cancel the cache load.
    void nextTick(() => {
      if (!open.value) {
        return
      }

      modelRows.value?.prefillCosts()

      if (providerId) {
        void loadCachedModels(providerId)
      }
    })
  },
  { immediate: true },
)

watch(
  () =>
    [
      draft.value.baseUrl,
      draft.value.protocol,
      draft.value.auth,
      draft.value.apiKey,
      removeKey.value,
      headersText.value,
    ] as const,
  () => clearRemote(),
)

const remoteFailureText = (result: Extract<ModelProviderListResult, { ok: false }>) =>
  t('settings.providers.test.failed', { message: errorText(result.message) })

const resolveRemoteModels = async (raw: RemoteModel[]): Promise<RemoteModel[]> => {
  if (raw.length === 0) {
    return []
  }

  // A listing that already names every model needs no catalog pass at all.
  const named = raw.every((model) => {
    const name = model.name?.trim()

    return Boolean(name) && name !== model.id
  })

  if (named) {
    return raw
  }

  return normalizeRemoteModels(raw, {
    providerId: catalogHint.value,
    baseUrl: draft.value.baseUrl.trim(),
    protocol: draft.value.protocol,
  }).catch(() => raw)
}

const loadCachedModels = async (providerId: string) => {
  if (!api) {
    return
  }

  const request = ++remoteRequest

  try {
    const cached = await api.models.cached(providerId)

    if (request !== remoteRequest || cached.length === 0) {
      return
    }

    const models = await resolveRemoteModels(cached)

    if (request === remoteRequest) {
      remoteModels.value = models
    }
  } catch {
    // Cache read failures are silent; the user can still fetch manually.
  }
}

const fetchRemoteModels = async () => {
  if (!api || remoteLoading.value) {
    return
  }

  // The listing travels the same path a chat would, so it carries the headers as edited, not as saved.
  if (headerIssue.value) {
    showMessage(headerIssue.value.error, { variant: 'error' })
    return
  }

  const headers = headersOfText()
  const request = ++remoteRequest

  remoteLoading.value = true

  try {
    const result = await api.models.list({
      providerId: draft.value.id,
      baseUrl: draft.value.baseUrl.trim(),
      protocol: draft.value.protocol,
      auth: draft.value.auth,
      headers,
      apiKey: draft.value.apiKey || undefined,
      removeApiKey: removeKey.value,
    })

    if (request !== remoteRequest) {
      return
    }

    if (result.ok) {
      const models = await resolveRemoteModels(result.models)

      if (request !== remoteRequest) {
        return
      }

      remoteModels.value = models

      if (models.length === 0) {
        showMessage(t('settings.providers.form.noModelsFetched'), { variant: 'warning' })
      }
    } else {
      showMessage(remoteFailureText(result), { variant: 'error' })
    }
  } catch (cause) {
    if (request === remoteRequest) {
      showMessage(errorText(cause), { variant: 'error' })
    }
  } finally {
    if (request === remoteRequest) {
      remoteLoading.value = false
    }
  }
}

const fetchOnKeyBlur = () => {
  if (
    keyAutoFetched ||
    savedKeyInUse.value ||
    draft.value.auth !== 'api-key' ||
    !draft.value.apiKey?.trim() ||
    !draft.value.baseUrl.trim()
  ) {
    return
  }

  keyAutoFetched = true
  void fetchRemoteModels()
}

const changeProtocol = (value: unknown) => {
  if (isModelProviderProtocol(value)) {
    const previousDefault = defaultImageApiFor(draft.value.protocol)
    const previousDecisionDefault = defaultDecisionApiFor(
      draft.value.baseUrl,
      undefined,
      draft.value.protocol,
    )

    draft.value.protocol = value

    if (!draft.value.imageApi || draft.value.imageApi === previousDefault) {
      draft.value.imageApi = defaultImageApiFor(value)
    }

    if (!draft.value.decisionApi || draft.value.decisionApi === previousDecisionDefault) {
      draft.value.decisionApi = defaultDecisionApiFor(draft.value.baseUrl, undefined, value)
    }
  }
}

const changeImageApi = (value: unknown) => {
  if (isModelImageApi(value)) {
    draft.value.imageApi = value
  }
}

const changeDecisionApi = (value: unknown) => {
  if (isModelDecisionApi(value)) {
    draft.value.decisionApi = value
  }
}

const changeAuth = (value: unknown) => {
  if (!isModelProviderAuth(value)) {
    return
  }

  draft.value.auth = value
  keyAutoFetched = false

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
    keyAutoFetched = false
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
  keyAutoFetched = false
  syncHeadersText()
}

const toggleSavedKey = () => {
  removeKey.value = !removeKey.value

  if (removeKey.value) {
    draft.value.apiKey = ''
  }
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

  try {
    await modelRows.value?.flushPrefill()

    // The note sits inside the editor, so the save waits for the JSON to parse
    if (headerIssue.value) {
      return
    }

    const headers = headersOfText()

    await props.save({
      id: props.provider?.id,
      name: draft.value.name,
      baseUrl: draft.value.baseUrl,
      website: draft.value.website,
      protocol: draft.value.protocol,
      auth: draft.value.auth,
      imageApi:
        draft.value.imageApi && draft.value.imageApi !== defaultImageApiFor(draft.value.protocol)
          ? draft.value.imageApi
          : undefined,
      decisionApi:
        draft.value.decisionApi &&
        draft.value.decisionApi !==
          defaultDecisionApiFor(draft.value.baseUrl, undefined, draft.value.protocol)
          ? draft.value.decisionApi
          : undefined,
      headers,
      disabled: draft.value.disabled,
      models: draft.value.models,
      apiKey:
        draft.value.auth === 'api-key' && !removeKey.value && draft.value.apiKey
          ? draft.value.apiKey
          : undefined,
      removeApiKey: draft.value.auth === 'api-key' && removeKey.value,
    })

    open.value = false
  } catch (cause) {
    showMessage(errorText(cause), { variant: 'error' })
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
      <PFormItem
        v-if="!provider"
        :label="t('settings.providers.form.preset')"
        label-class="text-xs font-medium"
      >
        <PSelect
          class="w-full"
          :model-value="presetId"
          :options="presetOptions"
          @update:model-value="applyPreset"
        />
      </PFormItem>

      <PFormItem :label="t('settings.providers.form.name')" label-class="text-xs font-medium">
        <PInput
          v-model.trim="draft.name"
          :placeholder="t('settings.providers.form.namePlaceholder')"
          autofocus
        />
      </PFormItem>

      <PFormItem :label="t('settings.providers.form.baseUrl')" label-class="text-xs font-medium">
        <PInput
          v-model.trim="draft.baseUrl"
          :placeholder="t('settings.providers.form.baseUrlPlaceholder')"
          autocomplete="off"
        />
      </PFormItem>

      <PFormItem :label="t('settings.providers.form.protocol')" label-class="text-xs font-medium">
        <PSelect
          class="w-full"
          :model-value="draft.protocol"
          :options="protocolOptions"
          @update:model-value="changeProtocol"
        />
      </PFormItem>

      <PFormItem :label="t('settings.providers.form.auth')" label-class="text-xs font-medium">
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
        :label="t('settings.providers.form.apiKey')"
        label-class="text-xs font-medium"
      >
        <div class="flex items-center gap-2">
          <PInput
            v-model.trim="draft.apiKey"
            password
            :disabled="removeKey || !keyringAvailable"
            :placeholder="apiKeyPlaceholder"
            autocomplete="off"
            @blur="fetchOnKeyBlur"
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
        :protocol="draft.protocol"
        :remote-models="remoteModels"
        :remote-loading="remoteLoading"
        @fetch-models="fetchRemoteModels"
      />

      <PFormItem v-if="hasImageModel" label-class="text-xs font-medium">
        <template #label>
          <span class="flex items-center gap-1 leading-5">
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

      <PFormItem v-if="hasDecisionModel" label-class="text-xs font-medium">
        <template #label>
          <span class="flex items-center gap-1 leading-5">
            {{ t('settings.providers.form.decisionApi') }}

            <InfoHint
              :label="t('settings.providers.form.decisionApi')"
              :text="t('settings.providers.form.decisionApiHint')"
            />
          </span>
        </template>

        <PSelect
          class="w-full"
          :model-value="
            draft.decisionApi ?? defaultDecisionApiFor(draft.baseUrl, undefined, draft.protocol)
          "
          :options="decisionApiOptions"
          @update:model-value="changeDecisionApi"
        />
      </PFormItem>

      <PFormItem :label="t('settings.providers.form.website')" label-class="text-xs font-medium">
        <PInput
          v-model.trim="draft.website"
          :placeholder="t('settings.providers.form.websitePlaceholder')"
          autocomplete="off"
        />
      </PFormItem>

      <PFormItem label-class="text-xs leading-5 font-medium">
        <template #label>
          <span class="flex items-center gap-1 flex items-center gap-1">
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
