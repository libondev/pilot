<script setup lang="ts">
import type {
  ModelProvider,
  ModelProviderAuth,
  ModelProviderProtocol,
  ProviderDraft,
} from '../../../shared/model-provider-schema.js'
import { computed, ref, watch } from 'vue'
import {
  isModelProviderAuth,
  isModelProviderProtocol,
  providerProtocols,
} from '../../../shared/model-provider-schema.js'
import {
  credentialAvailability,
  providerCredentials,
  saveModelProvider,
} from '../../composables/use-model-providers.js'
import { errorText } from '../../i18n/errors.js'
import { presetDraft, providerPresets } from '../../settings/provider-presets.js'

defineOptions({
  name: 'ProviderEditorModal',
})

const props = defineProps<{ provider: ModelProvider | null }>()
const open = defineModel<boolean>({ required: true })

const { t } = useI18n()

const api = window.electronAPI

const protocolLabels: Record<ModelProviderProtocol, string> = {
  'openai-completions': 'settings.providers.protocols.openai',
  'openai-responses': 'settings.providers.protocols.openaiResponses',
  'anthropic-messages': 'settings.providers.protocols.anthropic',
  'google-generative-ai': 'settings.providers.protocols.google',
}

const emptyDraft = (): ProviderDraft => ({
  name: '',
  baseUrl: '',
  protocol: 'openai-completions',
  auth: 'api-key',
  models: [{ id: '', name: '' }],
  apiKey: '',
})

const draft = ref<ProviderDraft>(emptyDraft())
const presetId = ref('custom')
const removeKey = ref(false)
const saving = ref(false)
const verifying = ref(false)
const verifyMessage = ref('')
const verifyOk = ref(false)
const error = ref('')

const existingCredential = computed(() =>
  props.provider?.credential ? providerCredentials.value[props.provider.credential] : undefined,
)
const keyLost = computed(() => Boolean(props.provider?.credential) && !existingCredential.value)

const protocolOptions = computed(() =>
  providerProtocols.map((value) => ({ value, label: t(protocolLabels[value]) })),
)

const authOptions = computed(() => [
  { value: 'api-key', label: t('settings.providers.form.authApiKey') },
  { value: 'none', label: t('settings.providers.form.authNone') },
])

const presetOptions = computed(() => [
  { value: 'custom', label: t('settings.providers.form.presetCustom') },
  ...providerPresets.map((preset) => ({ value: preset.id, label: preset.name })),
])

const keyringMessage = computed(() => {
  const state = credentialAvailability.value

  if (state.available) {
    return ''
  }

  return t(
    state.reason === 'insecure'
      ? 'settings.providers.keyUnavailableInsecure'
      : 'settings.providers.keyUnavailable',
  )
})

const reset = () => {
  const provider = props.provider

  draft.value = provider
    ? {
        name: provider.name,
        baseUrl: provider.baseUrl,
        protocol: provider.protocol,
        auth: provider.auth,
        models: provider.models.map((model) => ({ ...model })),
        apiKey: '',
      }
    : emptyDraft()
  presetId.value = 'custom'
  removeKey.value = false
  verifying.value = false
  verifyMessage.value = ''
  verifyOk.value = false
  error.value = ''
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
  }
}

const changeAuth = (value: unknown) => {
  if (!isModelProviderAuth(value)) {
    return
  }

  draft.value.auth = value

  if (value === 'none') {
    draft.value.apiKey = ''
    removeKey.value = false
    verifyMessage.value = ''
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
    return
  }

  const preset = providerPresets.find((entry) => entry.id === value)

  if (!preset) {
    return
  }

  draft.value = presetDraft(preset)
  removeKey.value = false
  verifying.value = false
  verifyMessage.value = ''
  verifyOk.value = false
}

watch(
  () => draft.value.apiKey,
  () => {
    verifyMessage.value = ''
    verifyOk.value = false
  },
)

const addModel = () => {
  draft.value.models.push({ id: '', name: '' })
}

const removeModel = (index: number) => {
  if (draft.value.models.length > 1) {
    draft.value.models.splice(index, 1)
  }
}

const removeSavedKey = () => {
  removeKey.value = true
  draft.value.apiKey = ''
}

const keepSavedKey = () => {
  removeKey.value = false
}

const verifySavedKey = async () => {
  const credentialId = props.provider?.credential

  if (!credentialId || !api) {
    return
  }

  verifying.value = true
  verifyMessage.value = ''
  verifyOk.value = false

  try {
    await api.credentials.verify(credentialId)
    verifyOk.value = true
    verifyMessage.value = t('settings.providers.form.verifyOk')
  } catch (cause) {
    verifyOk.value = false
    verifyMessage.value = errorText(cause)
  } finally {
    verifying.value = false
  }
}

const validate = () => {
  if (!draft.value.name.trim()) {
    return t('settings.providers.form.nameRequired')
  }

  const baseUrl = draft.value.baseUrl.trim()

  if (!baseUrl) {
    return t('settings.providers.form.baseUrlRequired')
  }

  if (!/^https?:\/\//i.test(baseUrl)) {
    return t('settings.providers.form.baseUrlInvalid')
  }

  if (draft.value.models.length === 0) {
    return t('settings.providers.form.modelRequired')
  }

  const ids = new Set<string>()

  for (const model of draft.value.models) {
    const id = model.id.trim()

    if (!id) {
      return t('settings.providers.form.modelIdRequired')
    }

    if (ids.has(id)) {
      return t('settings.providers.form.modelDuplicate')
    }

    ids.add(id)
  }

  return ''
}

const save = async () => {
  const problem = validate()

  if (problem) {
    error.value = problem

    return
  }

  saving.value = true
  error.value = ''

  try {
    const models = draft.value.models.map((model) => {
      const id = model.id.trim()
      const name = model.name?.trim()

      return {
        id,
        ...(name ? { name } : {}),
        ...(model.contextWindow ? { contextWindow: model.contextWindow } : {}),
        ...(model.maxTokens ? { maxTokens: model.maxTokens } : {}),
        ...(model.reasoning !== undefined ? { reasoning: model.reasoning } : {}),
      }
    })

    await saveModelProvider({
      ...(props.provider ? { id: props.provider.id } : {}),
      name: draft.value.name.trim(),
      baseUrl: draft.value.baseUrl.trim(),
      protocol: draft.value.protocol,
      auth: draft.value.auth,
      models,
      ...(draft.value.auth === 'api-key' && !removeKey.value && draft.value.apiKey?.trim()
        ? { apiKey: draft.value.apiKey.trim() }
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
            <span v-if="existingCredential" class="truncate text-xs text-foreground-secondary">
              {{ t('settings.providers.form.apiKeySaved', { hint: existingCredential.hint }) }}
            </span>

            <span v-else-if="keyLost" class="truncate text-xs text-foreground-secondary">
              {{ t('settings.providers.keyLost') }}
            </span>

            <PButton
              v-if="existingCredential && !removeKey"
              size="sm"
              variant="ghost"
              :loading="verifying"
              @click="verifySavedKey"
            >
              {{ t('settings.providers.form.verifyKey') }}
            </PButton>
          </div>
        </div>

        <PInput
          v-model="draft.apiKey"
          password
          :disabled="removeKey || !credentialAvailability.available"
          :placeholder="
            existingCredential
              ? t('settings.providers.form.apiKeyKeep')
              : t('settings.providers.form.apiKeyPlaceholder')
          "
          autocomplete="off"
        />

        <p
          v-if="verifyMessage"
          class="text-xs"
          :class="verifyOk ? 'text-green-700' : 'text-red-700'"
        >
          {{ verifyMessage }}
        </p>

        <p v-if="keyringMessage" class="text-xs text-foreground-secondary">{{ keyringMessage }}</p>

        <div v-if="existingCredential" class="flex items-center justify-between gap-2">
          <span class="text-xs text-foreground-secondary">
            {{ removeKey ? t('settings.providers.form.removeKeyPending') : '' }}
          </span>

          <PButton v-if="!removeKey" size="sm" variant="ghost" @click="removeSavedKey">
            {{ t('settings.providers.form.removeKey') }}
          </PButton>

          <PButton v-else size="sm" variant="ghost" @click="keepSavedKey">
            {{ t('settings.providers.form.keepKey') }}
          </PButton>
        </div>
      </div>

      <div class="space-y-2">
        <div class="flex items-center justify-between gap-2">
          <span class="text-xs font-medium text-foreground">
            {{ t('settings.providers.form.models') }}
          </span>

          <PButton size="sm" variant="ghost" @click="addModel">
            {{ t('settings.providers.form.addModel') }}
          </PButton>
        </div>

        <div v-for="(model, index) in draft.models" :key="index" class="flex items-start gap-2">
          <div class="grid flex-1 gap-2 sm:grid-cols-2">
            <PInput
              v-model="model.id"
              :placeholder="t('settings.providers.form.modelId')"
              :aria-label="t('settings.providers.form.modelId')"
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
            size="sm"
            :disabled="draft.models.length === 1"
            :aria-label="t('settings.providers.form.removeModel')"
            :title="t('settings.providers.form.removeModel')"
            @click="removeModel(index)"
          >
            <ITablerTrash />
          </PButton>
        </div>

        <p class="text-xs text-foreground-secondary">
          {{ t('settings.providers.form.modelDefaultsHint') }}
        </p>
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
