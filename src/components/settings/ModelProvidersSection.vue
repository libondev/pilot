<script setup lang="ts">
import type {
  ModelProvider,
  ModelProviderTestResult,
} from '../../../shared/providers/model-provider-schema.js'
import type { DeepReadonly } from 'vue'
import { onMounted, reactive, ref } from 'vue'
import ITablerLoader from '~icons/tabler/loader'
import ITablerPlugConnected from '~icons/tabler/plug-connected'
import ITablerPlugConnectedX from '~icons/tabler/plug-connected-x'
import {
  credentialOf,
  deleteModelProvider,
  modelProviders,
  modelProvidersError,
  modelProvidersLoading,
  refreshModelProviders,
  setProviderDisabled,
  useKeyringMessage,
} from '../../composables/use-model-providers.js'
import { errorText } from '../../i18n/errors.js'
import { electronApi as api } from '../../ipc/electron-api.js'
import ProviderEditorModal from './ProviderEditorModal.vue'
import SettingRow from './SettingRow.vue'
import SettingsSection from './SettingsSection.vue'

type ProviderView = DeepReadonly<ModelProvider>

const { t } = useI18n()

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
  // A result describes the configuration that produced it; editing drops it, so an old verdict
  // cannot outlive the fix that was just made.
  testResults.delete(provider.id)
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

// One entry per provider waiting on its probe: a second click on the same button starts nothing
// new, while other providers can be tested at the same time.
const testing = reactive(new Set<string>())

const testResults = reactive(new Map<string, ModelProviderTestResult>())

type TestFailure = Extract<ModelProviderTestResult, { ok: false }>

const failureText = (result: TestFailure) =>
  t(
    result.reason
      ? `settings.providers.test.failedBecause.${result.reason}`
      : 'settings.providers.test.failed',
    { message: result.message },
  )

const testOutcome = (provider: ProviderView) => testResults.get(provider.id)

// A region block is not a configuration mistake, so it keeps the failure icon but not the red.
const testClass = (provider: ProviderView) => {
  if (testing.has(provider.id)) {
    return 'bg-blue-100 text-blue-900'
  }

  const result = testOutcome(provider)

  if (!result) {
    return ''
  }

  if (result.ok) {
    return 'bg-green-200 text-green-900 hover:bg-green-100 active:bg-green-200'
  }

  return result.reason === 'region'
    ? 'bg-amber-200 text-amber-900 hover:bg-amber-100 active:bg-amber-200'
    : 'bg-red-200 text-red-900 hover:bg-red-100 active:bg-red-200'
}

const resultText = (provider: ProviderView) => {
  const result = testOutcome(provider)

  if (!result) {
    return ''
  }

  return result.ok
    ? t('settings.providers.test.ok', { model: result.model, ms: result.ms })
    : failureText(result)
}

const testTitle = (provider: ProviderView) => {
  if (testing.has(provider.id)) {
    return t('settings.providers.test.testing')
  }

  return resultText(provider) || t('settings.providers.test.action')
}

const testProvider = async (provider: ProviderView) => {
  if (!api || testing.has(provider.id)) {
    return
  }

  testing.add(provider.id)
  testResults.delete(provider.id)

  try {
    testResults.set(provider.id, await api.models.test(provider.id))
  } catch (cause) {
    testResults.set(provider.id, { ok: false, message: errorText(cause) })
  } finally {
    testing.delete(provider.id)
  }
}

onMounted(() => {
  void refreshModelProviders()
})
</script>

<template>
  <SettingsSection :title="t('settings.providers.title')" :hint="t('settings.providers.hint')">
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
          <SettingRow
            v-for="provider in modelProviders"
            :key="provider.id"
            :label="provider.name"
            :label-class="isDisabled(provider) ? 'line-through text-foreground-secondary' : ''"
            :description="provider.baseUrl"
          >
            <template #badge>
              <PBadge v-if="isDisabled(provider)" variant="gray-subtle">
                {{ t('settings.providers.disabled') }}
              </PBadge>
            </template>

            <template #default>
              <PToggle
                class="me-1"
                :model-value="!isDisabled(provider)"
                :aria-label="t('settings.providers.enable')"
                @change="toggle(provider, $event)"
              />

              <PTooltip
                :content="testTitle(provider)"
                position="top"
                max-width="420"
                content-class="whitespace-pre-wrap break-words"
              >
                <PButton
                  icon
                  size="xs"
                  variant="ghost"
                  :aria-label="testTitle(provider)"
                  :disabled="testing.has(provider.id) || !provider.models.length"
                  :aria-busy="testing.has(provider.id)"
                  :class="testClass(provider)"
                  @click="testProvider(provider)"
                >
                  <ITablerLoader v-if="testing.has(provider.id)" class="motion-safe:animate-spin" />
                  <ITablerPlugConnectedX v-else-if="testOutcome(provider)?.ok === false" />
                  <ITablerPlugConnected v-else />
                </PButton>
              </PTooltip>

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
                :data-agent-confirm="
                  t('settings.providers.deleteDescription', { name: provider.name })
                "
                @click="removing = provider"
              >
                <ITablerTrash />
              </PButton>
            </template>

            <template #note>
              <p
                v-if="keyWarning(provider)"
                class="flex items-center gap-1 mbe-1 text-xs text-foreground-secondary"
              >
                <ITablerKey class="size-3.5 shrink-0" />
                {{ keyWarning(provider) }}
              </p>

              <div v-if="provider.models.length" class="flex flex-wrap gap-1.5">
                <PBadge v-for="model in provider.models" :key="model.id" variant="secondary">
                  {{ model.name || model.id }}
                </PBadge>
              </div>

              <p v-else class="text-xs text-foreground-secondary">
                {{ t('settings.providers.noModels') }}
              </p>
            </template>
          </SettingRow>
        </div>
      </PConfirmPopover>
    </div>

    <ProviderEditorModal v-model="editorOpen" :provider="editing" />
  </SettingsSection>
</template>
