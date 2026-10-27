<script setup lang="ts">
import type { ModelProvider } from '../../../shared/providers/model-provider-schema.js'
import type { DeepReadonly } from 'vue'
import { onMounted, ref } from 'vue'
import {
  credentialOf,
  deleteModelProvider,
  modelProviders,
  modelProvidersError,
  modelProvidersLoading,
  refreshModelProviders,
  setProviderDisabled,
  testModelProvider,
  useKeyringMessage,
} from '../../composables/use-model-providers.js'
import { errorText } from '../../i18n/errors.js'
import { useProtocolLabel } from '../../settings/protocol-labels.js'
import ProviderEditorModal from './ProviderEditorModal.vue'
import SettingsSection from './SettingsSection.vue'

type ProviderView = DeepReadonly<ModelProvider>

const { t } = useI18n()

const protocolLabel = useProtocolLabel()

const editorOpen = ref(false)
const editing = ref<ProviderView | null>(null)

const keyringMessage = useKeyringMessage()

const keyLost = (provider: ProviderView) =>
  provider.auth === 'api-key' && Boolean(provider.credentialId) && !credentialOf(provider)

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

/**
 * A provider carries `disabled: true` once it is switched off; the field being absent is the normal
 * state. Flipping it goes through its own channel, so the rest of the configuration is left as it was.
 */
const isDisabled = (provider: ProviderView) => provider.disabled === true

// The section's own failures: deleting and switching both report here rather than beside the card.
const actionError = ref('')

const toggle = async (provider: ProviderView, value: unknown) => {
  if (typeof value !== 'boolean') {
    return
  }

  actionError.value = ''

  try {
    // The switch reports the state it moved to, which is the inverse of the stored flag
    await setProviderDisabled(provider.id, !value)
  } catch (cause) {
    actionError.value = errorText(cause)
  }
}

// Each card's hint follows its own probe, so the promise is kept per provider and its state never
// has to be mirrored anywhere else.
const probes = ref<Record<string, Promise<void> | undefined>>({})

const probe = (provider: ProviderView) => {
  probes.value[provider.id] = testModelProvider(provider.id)
}

const probeText = (status: string, error: unknown) =>
  status === 'pending'
    ? t('settings.providers.test.pending')
    : status === 'error'
      ? errorText(error)
      : t('settings.providers.test.success')

// The one confirmation popover covers every card, so the card under it is tracked here: `confirm`
// carries no target of its own, and the trash button reports the provider on its way to opening it.
const removing = ref<ProviderView | null>(null)

const confirmRemove = async () => {
  const provider = removing.value
  removing.value = null

  if (!provider) {
    return
  }

  actionError.value = ''

  try {
    await deleteModelProvider(provider.id)
  } catch (cause) {
    // The popover has closed by now, so the reason shows where the section's other errors live
    actionError.value = errorText(cause)
  }
}

onMounted(() => {
  void refreshModelProviders()
})
</script>

<template>
  <SettingsSection
    :title="t('settings.providers.title')"
    :description="t('settings.providers.description')"
  >
    <template #actions>
      <PButton class="shrink-0" variant="primary" @click="openCreate">
        {{ t('settings.providers.add') }}
      </PButton>
    </template>

    <div class="space-y-3">
      <PNote v-if="modelProvidersError" variant="error">{{ modelProvidersError }}</PNote>

      <PNote v-if="actionError" variant="error">{{ actionError }}</PNote>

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

      <PConfirmPopover
        v-else-if="modelProviders.length"
        trigger-selector="[data-remove-provider]"
        class="w-full"
        :title="t('settings.providers.deleteTitle')"
        :description="t('settings.providers.deleteDescription', { name: removing?.name ?? '' })"
        :confirm-text="t('settings.providers.deleteConfirm')"
        :cancel-text="t('settings.providers.cancel')"
        confirm-variant="error"
        position="bottom-end"
        @confirm="confirmRemove"
      >
        <div class="divide-y w-full rounded-lg border bg-background-100">
          <div
            v-for="provider in modelProviders"
            :key="provider.id"
            class="flex flex-col gap-2 p-3"
          >
            <div class="flex items-start justify-between gap-3">
              <div class="min-w-0" :class="isDisabled(provider) ? 'opacity-60' : ''">
                <div class="flex flex-wrap items-center gap-2">
                  <span class="truncate text-sm font-medium text-foreground">
                    {{ provider.name }}
                  </span>

                  <PBadge>{{ protocolLabel(provider.protocol) }}</PBadge>

                  <PBadge v-if="isDisabled(provider)">
                    {{ t('settings.providers.disabled') }}
                  </PBadge>
                </div>

                <div class="mt-1 break-all text-xs text-foreground-secondary">
                  {{ provider.baseUrl }}
                </div>
              </div>

              <div class="flex shrink-0 items-center gap-1">
                <PToggle
                  size="sm"
                  class="mr-1"
                  :model-value="!isDisabled(provider)"
                  :aria-label="t('settings.providers.enable')"
                  @change="toggle(provider, $event)"
                />

                <PHint :promise="probes[provider.id]" :duration="2000">
                  <template #default="{ status }">
                    <PButton
                      icon
                      size="xs"
                      variant="ghost"
                      :disabled="status === 'pending'"
                      :title="t('settings.providers.test.label')"
                      :aria-label="t('settings.providers.test.label')"
                      @click="probe(provider)"
                    >
                      <ITablerPlugConnected />
                    </PButton>
                  </template>

                  <template #content="{ status, error }">{{ probeText(status, error) }}</template>
                </PHint>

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
                  data-remove-provider
                  :title="t('settings.providers.delete')"
                  :aria-label="t('settings.providers.delete')"
                  @click="removing = provider"
                >
                  <ITablerTrash />
                </PButton>
              </div>
            </div>

            <p
              v-if="keyWarning(provider)"
              class="flex items-center gap-1 text-xs text-foreground-secondary"
            >
              <ITablerKey class="size-3.5 shrink-0" />
              {{ keyWarning(provider) }}
            </p>

            <div v-if="provider.models.length" class="flex flex-wrap gap-1.5">
              <PBadge v-for="model in provider.models" :key="model.id">
                {{ model.name || model.id }}
              </PBadge>
            </div>

            <p v-else class="text-xs text-foreground-secondary">
              {{ t('settings.providers.noModels') }}
            </p>
          </div>
        </div>
      </PConfirmPopover>
    </div>

    <ProviderEditorModal v-model="editorOpen" :provider="editing" />
  </SettingsSection>
</template>
