<script setup lang="ts">
import type {
  CredentialInfo,
  ProtectorAvailability,
} from '../../../shared/credentials/credentials.js'
import { computed, shallowRef } from 'vue'
import { errorText } from '../../i18n/errors.js'
import SettingRow from './SettingRow.vue'

/**
 * Saving and clearing are passed in because each service keeps its key under its own credential id;
 * the rows carry no card of their own, since the page puts both services in one.
 */
const props = defineProps<{
  providerLabel: string
  providerHint: string
  options: { value: string; label: string }[]
  provider: string
  keyLabel: string
  keyHint: string
  keyPlaceholder: string
  /** False for the built-in fetcher, which has no service behind it. */
  showKey: boolean
  note?: string
  credential?: CredentialInfo
  availability: ProtectorAvailability
  saveKey: (apiKey: string) => Promise<void>
  clearKey: () => Promise<void>
  saveLabel: string
  removeLabel: string
}>()

const emit = defineEmits<{ 'update:provider': [string] }>()

const { t } = useI18n()

const draft = shallowRef('')
const saving = shallowRef(false)
const error = shallowRef('')

const placeholder = computed(() => props.credential?.hint ?? props.keyPlaceholder)

const keyringMessage = computed(() => {
  const state = props.availability

  if (state.available) {
    return ''
  }

  return t(
    state.reason === 'insecure'
      ? 'settings.providers.keyUnavailableInsecure'
      : 'settings.providers.keyUnavailable',
  )
})

const changeProvider = (value: unknown) => {
  if (typeof value !== 'string') {
    return
  }

  draft.value = ''
  error.value = ''
  emit('update:provider', value)
}

const run = async (action: () => Promise<void>) => {
  saving.value = true
  error.value = ''

  try {
    await action()
    draft.value = ''
  } catch (cause) {
    error.value = errorText(cause)
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <div class="divide-y">
    <SettingRow :label="providerLabel" :hint="providerHint">
      <template #default="{ labelId }">
        <PSelect
          class="w-40"
          position="bottom-end"
          :model-value="provider"
          :options="options"
          :aria-labelledby="labelId"
          @update:model-value="changeProvider"
        />
      </template>
    </SettingRow>

    <p v-if="note" class="p-3 text-[13px] text-foreground-secondary">{{ note }}</p>

    <div v-else-if="showKey" class="space-y-2 p-3">
      <div class="flex items-center gap-2">
        <span class="text-sm text-foreground">{{ keyLabel }}</span>

        <InfoHint :label="keyLabel" :text="keyHint" />
      </div>

      <div class="flex items-center gap-2">
        <div class="min-w-0 flex-1">
          <PInput
            v-model.trim="draft"
            password
            :disabled="!availability.available"
            :placeholder="placeholder"
            autocomplete="off"
          />
        </div>

        <PButton
          v-if="credential"
          variant="ghost"
          class="text-red-900"
          :disabled="saving"
          @click="run(clearKey)"
        >
          {{ removeLabel }}
        </PButton>

        <PButton
          variant="primary"
          :loading="saving"
          :disabled="!draft.trim() || !availability.available"
          :data-agent-confirm="t('settings.keySaveConfirm')"
          @click="run(() => saveKey(draft.trim()))"
        >
          {{ saveLabel }}
        </PButton>
      </div>

      <PAlert v-if="keyringMessage" variant="warning" :text="keyringMessage" />
      <PAlert v-if="error" variant="error" :text="error" />
    </div>
  </div>
</template>
