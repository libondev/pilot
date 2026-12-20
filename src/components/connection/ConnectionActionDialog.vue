<script setup lang="ts">
import { useMessage } from 'pxd/composables/use-message'
import { computed, shallowRef, watch } from 'vue'
import { errorText } from '../../i18n/errors.js'
import { electronApi } from '../../ipc/electron-api.js'

const props = defineProps<{
  modelValue: boolean
  action: 'stop-codespace' | 'disconnect'
  connectionId: string
  name: string
}>()

const emit = defineEmits<{
  'update:modelValue': [value: boolean]
}>()

const { t } = useI18n()
const showMessage = useMessage
const busy = shallowRef(false)
const failure = shallowRef('')

const heading = computed(() =>
  props.action === 'stop-codespace'
    ? t('chat.connection.stopCodespaceTitle', { name: props.name })
    : t('chat.connection.disconnectTitle', { name: props.name }),
)

const description = computed(() =>
  props.action === 'stop-codespace'
    ? t('chat.connection.stopCodespaceHint')
    : t('chat.connection.disconnectHint'),
)

const confirmText = computed(() =>
  props.action === 'stop-codespace'
    ? t('chat.connection.stopCodespace')
    : t('chat.connection.disconnectConfirm'),
)

watch(
  () => props.modelValue,
  (open) => {
    if (open) {
      failure.value = ''
    }
  },
)

const close = () => {
  if (!busy.value) {
    emit('update:modelValue', false)
  }
}

const apply = async () => {
  if (busy.value) {
    return
  }

  busy.value = true
  failure.value = ''

  try {
    if (props.action === 'stop-codespace') {
      await electronApi?.connections.stopCodespace(props.connectionId)
      showMessage(t('chat.connection.codespaceStoppedToast', { name: props.name }), {
        variant: 'success',
      })
    } else {
      await electronApi?.connections.disconnect(props.connectionId)
      showMessage(t('chat.connection.disconnectedToast', { name: props.name }), {
        variant: 'success',
      })
    }

    emit('update:modelValue', false)
  } catch (cause) {
    failure.value = errorText(cause)
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <PModal
    :model-value="modelValue"
    width="520px"
    :heading="heading"
    :subtitle="description"
    :before-close="() => !busy"
    @update:model-value="emit('update:modelValue', $event)"
  >
    <PAlert v-if="failure" variant="error" :text="failure" />

    <template #footer>
      <PButton :disabled="busy" @click="close">
        {{ t('chat.cancel') }}
      </PButton>

      <PButton variant="warning" :loading="busy" :disabled="busy" @click="apply">
        {{ confirmText }}
      </PButton>
    </template>
  </PModal>
</template>
