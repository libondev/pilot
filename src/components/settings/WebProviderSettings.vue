<script setup lang="ts">
import type {
  CredentialInfo,
  ProtectorAvailability,
} from '../../../shared/credentials/credentials.js'
import { computed, ref } from 'vue'
import { errorText } from '../../i18n/errors.js'
import SettingRow from './SettingRow.vue'

/**
 * One web service's rows: which provider a tool uses, and the key that provider needs. Saving and
 * clearing are passed in because each service keeps its key under its own credential id, and the
 * provider the key belongs to is the page's state, not this component's.
 *
 * The rows carry no card of their own: the page puts both services in one, so the two are read as
 * two halves of the same setting rather than as two settings.
 */
const props = defineProps<{
  providerLabel: string
  providerHint: string
  options: { value: string; label: string }[]
  provider: string
  keyLabel: string
  keyHint: string
  keyPlaceholder: string
  /** False for the built-in fetcher, which has no service behind it and nothing to authenticate. */
  showKey: boolean
  /** Replaces the key rows when the vendor's key is already entered elsewhere on the page. */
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

const draft = ref('')
const saving = ref(false)
const error = ref('')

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

// The draft belonged to the previous provider, so a switch clears it instead of offering to save it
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
          variant="primary"
          :loading="saving"
          :disabled="!draft.trim() || !availability.available"
          :data-agent-confirm="t('settings.keySaveConfirm')"
          @click="run(() => saveKey(draft.trim()))"
        >
          {{ saveLabel }}
        </PButton>

        <PButton
          v-if="credential"
          variant="ghost"
          class="text-red-900"
          :disabled="saving"
          @click="run(clearKey)"
        >
          {{ removeLabel }}
        </PButton>
      </div>

      <PNote v-if="keyringMessage" variant="warning" :text="keyringMessage" />
      <PNote v-if="error" variant="error" :text="error" />
    </div>
  </div>
</template>
