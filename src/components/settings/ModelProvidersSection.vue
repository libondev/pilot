<script setup lang="ts">
import type { ModelProvider, ModelProviderProtocol } from '../../../shared/model-provider-schema.js'
import type { DeepReadonly } from 'vue'
import { computed, onMounted, ref } from 'vue'
import {
  credentialAvailability,
  deleteModelProvider,
  modelProviders,
  modelProvidersError,
  modelProvidersLoading,
  providerCredentials,
  refreshModelProviders,
} from '../../composables/use-model-providers.js'
import { errorText } from '../../i18n/errors.js'
import ProviderEditorModal from './ProviderEditorModal.vue'

defineOptions({
  name: 'ModelProvidersSection',
})

type ProviderView = DeepReadonly<ModelProvider>

const { t } = useI18n()

const protocolLabels: Record<ModelProviderProtocol, string> = {
  'openai-completions': 'settings.providers.protocols.openai',
  'openai-responses': 'settings.providers.protocols.openaiResponses',
  'anthropic-messages': 'settings.providers.protocols.anthropic',
  'google-generative-ai': 'settings.providers.protocols.google',
}

const editorOpen = ref(false)
const editing = ref<ModelProvider | null>(null)
const deleteOpen = ref(false)
const deleteTarget = ref<ProviderView | null>(null)
const deleting = ref(false)
const deleteError = ref('')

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

const protocolLabel = (protocol: ModelProviderProtocol) => t(protocolLabels[protocol])

const credentialOf = (provider: ProviderView) =>
  provider.credential ? providerCredentials.value[provider.credential] : undefined

const keyLost = (provider: ProviderView) =>
  provider.auth === 'api-key' && Boolean(provider.credential) && !credentialOf(provider)

const openCreate = () => {
  editing.value = null
  editorOpen.value = true
}

const openEdit = (provider: ProviderView) => {
  editing.value = {
    id: provider.id,
    name: provider.name,
    baseUrl: provider.baseUrl,
    protocol: provider.protocol,
    auth: provider.auth,
    ...(provider.credential ? { credential: provider.credential } : {}),
    models: provider.models.map((model) => ({
      ...model,
      ...(model.name ? { name: model.name } : {}),
    })),
  }
  editorOpen.value = true
}

const askDelete = (provider: ProviderView) => {
  deleteTarget.value = provider
  deleteError.value = ''
  deleteOpen.value = true
}

const confirmDelete = async () => {
  if (!deleteTarget.value) {
    return
  }

  deleting.value = true
  deleteError.value = ''

  try {
    await deleteModelProvider(deleteTarget.value.id)
    deleteOpen.value = false
    deleteTarget.value = null
  } catch (cause) {
    deleteError.value = errorText(cause)
  } finally {
    deleting.value = false
  }
}

onMounted(() => {
  void refreshModelProviders()
})
</script>

<template>
  <section class="space-y-3 border-t pt-5">
    <div class="flex items-start justify-between gap-4">
      <div class="min-w-0">
        <h2 class="text-sm font-medium text-foreground">{{ t('settings.providers.title') }}</h2>

        <p class="mt-1 text-xs text-foreground-secondary">
          {{ t('settings.providers.description') }}
        </p>
      </div>

      <PButton class="shrink-0" size="sm" variant="primary" @click="openCreate">
        {{ t('settings.providers.add') }}
      </PButton>
    </div>

    <PNote v-if="modelProvidersError" variant="error">{{ modelProvidersError }}</PNote>

    <PNote v-if="keyringMessage" variant="warning">{{ keyringMessage }}</PNote>

    <p
      v-if="modelProvidersLoading && !modelProviders.length"
      class="text-xs text-foreground-secondary"
    >
      {{ t('settings.providers.loading') }}
    </p>

    <PEmptyState
      v-if="!modelProviders.length && !modelProvidersError && !modelProvidersLoading"
      :title="t('settings.providers.emptyTitle')"
      :description="t('settings.providers.emptyDescription')"
    >
      <template #icon>
        <ITablerServer class="text-4xl" />
      </template>

      <PButton size="sm" @click="openCreate">{{ t('settings.providers.add') }}</PButton>
    </PEmptyState>

    <div v-else-if="modelProviders.length" class="space-y-2">
      <PCard v-for="provider in modelProviders" :key="provider.id">
        <div class="space-y-3">
          <div class="flex items-start justify-between gap-3">
            <div class="min-w-0">
              <div class="flex flex-wrap items-center gap-2">
                <span class="truncate text-sm font-medium text-foreground">
                  {{ provider.name }}
                </span>

                <span class="rounded-md border px-1.5 py-0.5 text-xs text-foreground-secondary">
                  {{ protocolLabel(provider.protocol) }}
                </span>
              </div>

              <div class="mt-1 break-all text-xs text-foreground-secondary">
                {{ provider.baseUrl }}
              </div>
            </div>

            <div class="flex shrink-0 items-center gap-1">
              <PButton
                icon
                variant="ghost"
                size="sm"
                :title="t('settings.providers.edit')"
                :aria-label="t('settings.providers.edit')"
                @click="openEdit(provider)"
              >
                <ITablerPencil />
              </PButton>

              <PButton
                icon
                variant="ghost"
                size="sm"
                :title="t('settings.providers.delete')"
                :aria-label="t('settings.providers.delete')"
                @click="askDelete(provider)"
              >
                <ITablerTrash />
              </PButton>
            </div>
          </div>

          <div class="flex items-center gap-1.5 text-xs text-foreground-secondary">
            <ITablerKey class="size-3.5 shrink-0" />

            <span v-if="provider.auth === 'none'">{{ t('settings.providers.keyless') }}</span>

            <span v-else-if="credentialOf(provider)">
              {{ t('settings.providers.keySaved', { hint: credentialOf(provider)?.hint }) }}
            </span>

            <span v-else-if="keyLost(provider)">{{ t('settings.providers.keyLost') }}</span>

            <span v-else>{{ t('settings.providers.keyMissing') }}</span>
          </div>

          <div class="space-y-1.5">
            <div class="text-xs font-medium text-foreground-secondary">
              {{ t('settings.providers.models') }}
            </div>

            <div v-if="provider.models.length" class="flex flex-wrap gap-1.5">
              <span
                v-for="model in provider.models"
                :key="model.id"
                class="rounded-md border px-2 py-1 text-xs text-gray-900"
              >
                {{ model.name || model.id }}

                <span
                  v-if="model.name && model.name !== model.id"
                  class="text-foreground-secondary"
                >
                  · {{ model.id }}
                </span>
              </span>
            </div>

            <p v-else class="text-xs text-foreground-secondary">
              {{ t('settings.providers.noModels') }}
            </p>
          </div>
        </div>
      </PCard>
    </div>

    <ProviderEditorModal v-model="editorOpen" :provider="editing" />

    <PModal
      v-model="deleteOpen"
      :title="t('settings.providers.deleteTitle')"
      width="28rem"
      closeable
    >
      <p class="text-sm text-gray-900">
        {{ t('settings.providers.deleteDescription', { name: deleteTarget?.name ?? '' }) }}
      </p>

      <PNote v-if="deleteError" variant="error" class="mt-3">{{ deleteError }}</PNote>

      <template #footer>
        <PButton :disabled="deleting" @click="deleteOpen = false">
          {{ t('settings.providers.cancel') }}
        </PButton>

        <PButton variant="error" :loading="deleting" @click="confirmDelete">
          {{ t('settings.providers.deleteConfirm') }}
        </PButton>
      </template>
    </PModal>
  </section>
</template>
