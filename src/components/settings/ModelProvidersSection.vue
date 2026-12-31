<script setup lang="ts">
import type {
  ModelProvider,
  ModelProviderTestResult,
} from '../../../shared/providers/model-provider-schema.js'
import type { DeepReadonly } from 'vue'
import { defineAsyncComponent, onMounted, reactive, shallowRef } from 'vue'
import ITablerLoader from '~icons/tabler/loader'
import ITablerPlugConnected from '~icons/tabler/plug-connected'
import ITablerPlugConnectedX from '~icons/tabler/plug-connected-x'
import ITablerWorld from '~icons/tabler/world'
import { useActionError } from '../../composables/settings/use-action-error.js'
import { useLazyModal } from '../../composables/settings/use-lazy-modal.js'
import { useModelProviders } from '../../composables/use-model-providers.js'
import { errorText } from '../../i18n/errors.js'
import { electronApi as api } from '../../ipc/electron-api.js'
import RemoveButton from './RemoveButton.vue'
import RemoveConfirm from './RemoveConfirm.vue'
import SettingRow from './SettingRow.vue'
import SettingsSection from './SettingsSection.vue'

const ProviderEditorModal = defineAsyncComponent(() => import('./ProviderEditorModal.vue'))

type ProviderView = DeepReadonly<ModelProvider>

const { t } = useI18n()

const {
  credentialAvailability,
  credentialOf,
  deleteModelProvider,
  keyringMessage,
  modelProviders,
  modelProvidersError,
  modelProvidersLoading,
  refreshModelProviders,
  saveModelProvider,
  setProviderDisabled,
} = useModelProviders()

const { open: editorOpen, mounted: editorMounted } = useLazyModal()
const editing = shallowRef<ProviderView | null>(null)

const keyLost = (provider: ProviderView) =>
  provider.auth === 'api-key' && Boolean(provider.credentialId) && !credentialOf(provider)

/** The card names the key only when it cannot be used; which key is stored is the editor's business. */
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
  // A result describes the configuration that produced it, so editing drops it
  testResults.delete(provider.id)
  editing.value = provider
  editorOpen.value = true
}

/** Absent means enabled; flipping the flag goes through its own channel. */
const isDisabled = (provider: ProviderView) => provider.disabled === true

const { run } = useActionError()

const toggle = (provider: ProviderView, value: unknown) => {
  if (typeof value === 'boolean') {
    // The switch reports the state it moved to, which is the inverse of the stored flag
    void run(() => setProviderDisabled(provider.id, !value))
  }
}

// The one popover covers every card, so the card under it is tracked here: `confirm` carries no
// target. Kept past close for the leave transition; only the fields the copy needs.
type RemovingProvider = { id: string; name: string }

const removing = shallowRef<RemovingProvider | null>(null)

const confirmRemove = async () => {
  const provider = removing.value

  if (provider) {
    await run(() => deleteModelProvider(provider.id))
  }
}

// One entry per provider waiting on its probe: a second click starts nothing new.
const testing = reactive(new Set<string>())

const testResults = reactive(new Map<string, ModelProviderTestResult>())

type TestFailure = Extract<ModelProviderTestResult, { ok: false }>

const failureText = (result: TestFailure) =>
  t('settings.providers.test.failed', { message: errorText(result.message) })

const testOutcome = (provider: ProviderView) => testResults.get(provider.id)

// A failed probe is a failure; the raw status and sentence say which one
const testClass = (provider: ProviderView) => {
  if (testing.has(provider.id)) {
    return 'bg-blue-100 text-blue-900'
  }

  const result = testOutcome(provider)

  if (!result) {
    return ''
  }

  return result.ok
    ? 'bg-green-200 text-green-900 hover:bg-green-100 active:bg-green-200'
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
      <PAlert v-if="modelProvidersError" variant="error">{{ modelProvidersError }}</PAlert>

      <PAlert v-if="keyringMessage" variant="warning">{{ keyringMessage }}</PAlert>

      <p
        v-if="modelProvidersLoading && !modelProviders.length"
        class="h-5 leading-5 text-xs text-foreground-secondary"
      >
        {{ t('settings.providers.loading') }}
      </p>

      <RemoveConfirm
        v-if="modelProviders.length"
        trigger="[data-remove-provider]"
        :heading="t('settings.providers.deleteTitle')"
        :description="t('settings.providers.deleteDescription', { name: removing?.name ?? '' })"
        :confirm-text="t('settings.providers.deleteConfirm')"
        :cancel-text="t('settings.providers.cancel')"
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
              <PTag v-if="isDisabled(provider)" variant="gray-subtle">
                {{ t('settings.providers.disabled') }}
              </PTag>
            </template>

            <template #default>
              <PButton
                v-if="provider.website"
                as="a"
                icon-only
                size="xs"
                variant="ghost"
                :href="provider.website"
                target="_blank"
                rel="noreferrer"
                :title="t('settings.providers.openWebsite')"
                :aria-label="t('settings.providers.openWebsite')"
              >
                <ITablerWorld />
              </PButton>

              <RemoveButton
                data-remove-provider
                :label="t('settings.providers.delete')"
                :confirm="t('settings.providers.deleteDescription', { name: provider.name })"
                @click="removing = { id: provider.id, name: provider.name }"
              />

              <PTooltip :content="testTitle(provider)" position="top" max-width="420">
                <PButton
                  icon-only
                  size="xs"
                  variant="ghost"
                  :aria-label="testTitle(provider)"
                  :disabled="testing.has(provider.id) || !provider.models.length"
                  :aria-busy="testing.has(provider.id)"
                  :class="testClass(provider)"
                  @click="testProvider(provider)"
                >
                  <ITablerLoader
                    v-if="testing.has(provider.id)"
                    class="animate-spin motion-reduced:animate-none!"
                  />
                  <ITablerPlugConnectedX v-else-if="testOutcome(provider)?.ok === false" />
                  <ITablerPlugConnected v-else />
                </PButton>
              </PTooltip>

              <PButton
                icon-only
                size="xs"
                variant="ghost"
                :title="t('settings.providers.edit')"
                :aria-label="t('settings.providers.edit')"
                @click="openEdit(provider)"
              >
                <ITablerPencil />
              </PButton>

              <PSwitch
                class="ms-1"
                :model-value="!isDisabled(provider)"
                :aria-label="t('settings.providers.enable')"
                @change="toggle(provider, $event)"
              />
            </template>

            <template #note>
              <p
                v-if="keyWarning(provider)"
                class="flex items-center gap-1 mbe-1 h-5 leading-5 text-xs text-foreground-secondary"
              >
                <ITablerKey class="size-3.5 shrink-0" />
                {{ keyWarning(provider) }}
              </p>

              <div v-if="provider.models.length" class="flex flex-wrap gap-1.5">
                <PTag v-for="model in provider.models" :key="model.id" variant="secondary">
                  {{ model.name || model.id }}
                </PTag>
              </div>

              <p v-else class="h-5 leading-5 text-xs text-foreground-secondary">
                {{ t('settings.providers.noModels') }}
              </p>
            </template>
          </SettingRow>
        </div>
      </RemoveConfirm>

      <PEmpty
        v-else-if="!modelProvidersError && !modelProvidersLoading"
        :heading="t('settings.providers.emptyTitle')"
      >
        <template #icon>
          <ITablerServer class="text-4xl" />
        </template>

        <PButton @click="openCreate">{{ t('settings.providers.add') }}</PButton>
      </PEmpty>
    </div>

    <ProviderEditorModal
      v-if="editorMounted"
      v-model="editorOpen"
      :provider="editing"
      :credential="editing ? credentialOf(editing) : undefined"
      :keyring-available="credentialAvailability.available"
      :keyring-message="keyringMessage"
      :save="saveModelProvider"
    />
  </SettingsSection>
</template>
