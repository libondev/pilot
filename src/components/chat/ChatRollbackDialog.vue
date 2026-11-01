<script setup lang="ts">
import type {
  ChatRollbackOutcome,
  ChatRollbackPreview,
  ChatRollbackRestore,
} from '../../../shared/chat/chat.js'
import { computed, ref, watch } from 'vue'
import { useChatSessionContext } from '../../contexts/chat-session.js'

/**
 * The confirmation for a rewind. What a rollback would cut is this dialog's own subject, so it reads
 * the preview itself and the page only learns what happened.
 */
const props = defineProps<{
  /** The prompt to rewind to; null keeps the dialog closed. */
  target: { id: string; content: string } | null
}>()

const emit = defineEmits<{
  close: []
  applied: [outcome: ChatRollbackOutcome, restore: ChatRollbackRestore]
}>()

const { t } = useI18n()
const chat = useChatSessionContext()

const preview = ref<ChatRollbackPreview | null>(null)
const rollingBack = ref(false)

/** No checkpoint means no file options: the dialog then only offers the message cut. */
const canRestoreFiles = computed(() => (preview.value?.files.length ?? 0) > 0)

const summary = computed(() =>
  t('chat.rollbackConfirm.summary', {
    messages: preview.value?.messages ?? 0,
    files: preview.value?.files.length ?? 0,
  }),
)

// A preview is an explanation, not a prerequisite: a failed read still leaves the plain rollback
let previewToken = 0

watch(
  () => props.target?.id,
  async (id) => {
    const token = (previewToken += 1)
    preview.value = null

    if (!id) {
      return
    }

    const next = await chat.previewRollback(id)

    // The user may have picked another message while this read was in flight
    if (token === previewToken) {
      preview.value = next
    }
  },
  { immediate: true },
)

const apply = async (restore: ChatRollbackRestore) => {
  const target = props.target

  if (!target || rollingBack.value) {
    return
  }

  rollingBack.value = true

  try {
    const outcome = await chat.rollback(target.id, restore)

    if (outcome) {
      emit('applied', outcome, restore)
    }
  } finally {
    rollingBack.value = false
  }
}
</script>

<template>
  <PModal
    width="520px"
    :model-value="Boolean(target)"
    :title="t('chat.rollbackConfirm.title')"
    :subtitle="t('chat.rollbackConfirm.description')"
    @update:model-value="emit('close')"
  >
    <p v-if="preview" class="text-xs text-foreground-secondary">{{ summary }}</p>

    <template #footer>
      <PButton :disabled="rollingBack" @click="emit('close')">
        {{ t('chat.rollbackConfirm.cancel') }}
      </PButton>

      <div class="flex items-center gap-2">
        <PButton v-if="canRestoreFiles" :disabled="rollingBack" @click="apply('code')">
          {{ t('chat.rollbackConfirm.code') }}
        </PButton>

        <PButton
          :variant="canRestoreFiles ? undefined : 'primary'"
          :disabled="rollingBack"
          @click="apply('conversation')"
        >
          {{ t('chat.rollbackConfirm.conversation') }}
        </PButton>

        <PButton
          v-if="canRestoreFiles"
          variant="primary"
          :disabled="rollingBack"
          @click="apply('both')"
        >
          {{ t('chat.rollbackConfirm.both') }}
        </PButton>
      </div>
    </template>
  </PModal>
</template>
