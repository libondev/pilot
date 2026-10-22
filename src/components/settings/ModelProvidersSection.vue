<script setup lang="ts">
import type { ModelProvider } from '../../../shared/providers/model-provider-schema.js'
import type { ProviderSource } from '../../settings/provider-drafts.js'
import type { DeepReadonly } from 'vue'
import { onMounted, ref } from 'vue'
import { useConfirmDelete } from '../../composables/use-confirm-delete.js'
import {
  credentialOf,
  deleteModelProvider,
  modelProviders,
  modelProvidersError,
  modelProvidersLoading,
  refreshModelProviders,
  useKeyringMessage,
} from '../../composables/use-model-providers.js'
import { useProtocolLabel } from '../../settings/protocol-labels.js'
import ConfirmDeleteModal from '../common/ConfirmDeleteModal.vue'
import ProviderEditorModal from './ProviderEditorModal.vue'

type ProviderView = DeepReadonly<ModelProvider>

const { t } = useI18n()

const protocolLabel = useProtocolLabel()

const editorOpen = ref(false)
const editing = ref<ProviderSource | null>(null)

const keyringMessage = useKeyringMessage()

const keyLost = (provider: ProviderView) =>
  provider.auth === 'api-key' && Boolean(provider.credential) && !credentialOf(provider)

/**
 * A card only mentions the key when it cannot be used. Which key is stored is the editor's business -
 * it shows the hint in the empty field - so the list stays a summary of what each provider is.
 */
const keyWarning = (provider: ProviderView) => {
  if (provider.auth === 'none' || credentialOf(provider)) {
    return ''
  }

  return t(keyLost(provider) ? 'settings.providers.keyLost' : 'settings.providers.keyMissing')
}

const openCreate = () => {
  editing.value = null
  editorOpen.value = true
}

const openEdit = (provider: ProviderView) => {
  editing.value = provider
  editorOpen.value = true
}

const {
  open: deleteOpen,
  target: deleteTarget,
  deleting,
  error: deleteError,
  ask: askDelete,
  confirm: confirmDelete,
} = useConfirmDelete<ProviderView>((provider) => deleteModelProvider(provider.id))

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

      <PButton class="shrink-0" variant="primary" @click="openCreate">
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

      <PButton @click="openCreate">{{ t('settings.providers.add') }}</PButton>
    </PEmptyState>

    <div v-else-if="modelProviders.length" class="space-y-2">
      <PCard v-for="provider in modelProviders" :key="provider.id">
        <div class="space-y-2">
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
                size="xs"
                variant="ghost"
                :title="t('settings.providers.edit')"
                :aria-label="t('settings.providers.edit')"
                @click="openEdit(provider)"
              >
                <ITablerPencil />
              </PButton>

              <PButton
                icon
                size="xs"
                variant="ghost"
                class="text-red-900"
                :title="t('settings.providers.delete')"
                :aria-label="t('settings.providers.delete')"
                @click="askDelete(provider)"
              >
                <ITablerTrash />
              </PButton>
            </div>
          </div>

          <p
            v-if="keyWarning(provider)"
            class="flex items-center gap-1.5 text-xs text-foreground-secondary"
          >
            <ITablerKey class="size-3.5 shrink-0" />
            {{ keyWarning(provider) }}
          </p>

          <div class="space-y-1.5">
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

    <ConfirmDeleteModal
      v-model="deleteOpen"
      :title="t('settings.providers.deleteTitle')"
      :description="t('settings.providers.deleteDescription', { name: deleteTarget?.name ?? '' })"
      :confirm-label="t('settings.providers.deleteConfirm')"
      :cancel-label="t('settings.providers.cancel')"
      :busy="deleting"
      :error="deleteError"
      @confirm="confirmDelete"
    />
  </section>
</template>
