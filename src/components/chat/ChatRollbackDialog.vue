<script setup lang="ts">
import type {
  ChatRollbackOutcome,
  ChatRollbackPreview,
  ChatRollbackRestore,
} from '../../../shared/chat/chat.js'
import { computed, shallowRef, watch } from 'vue'
import { useChatSessionContext } from '../../contexts/chat-session.js'

/** Reads its own preview; the page only learns the outcome. */
const props = defineProps<{
  /** The prompt to rewind to; `null` keeps the dialog closed. */
  target: { id: string; content: string } | null
}>()

const emit = defineEmits<{
  close: []
  applied: [outcome: ChatRollbackOutcome, restore: ChatRollbackRestore]
}>()

const { t } = useI18n()
const chat = useChatSessionContext()

const preview = shallowRef<ChatRollbackPreview | null>(null)
const rollingBack = shallowRef(false)
const confirmed = shallowRef(false)
const conflicts = computed(() => preview.value?.files.filter((file) => file.conflict) ?? [])
const needsConfirmation = computed(() => conflicts.value.length > 0 && !confirmed.value)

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
    confirmed.value = false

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
    const confirmation = confirmed.value ? preview.value?.confirmation : undefined
    const outcome = await chat.rollback(target.id, restore, confirmation)

    if (outcome) {
      emit('applied', outcome, restore)
    } else if (props.target === target) {
      confirmed.value = false
      const next = await chat.previewRollback(target.id)
      if (props.target === target) {
        preview.value = next
      }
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
    :heading="t('chat.rollbackConfirm.title')"
    :subtitle="t('chat.rollbackConfirm.description')"
    @update:model-value="emit('close')"
  >
    <p class="min-h-4 text-xs text-foreground-secondary">{{ preview && summary }}</p>

    <div v-if="conflicts.length" class="mt-3 space-y-2 text-sm">
      <p>{{ t('chat.rollbackConfirm.conflicts') }}</p>
      <ul class="max-h-40 overflow-auto text-xs">
        <li v-for="file in conflicts" :key="file.path" class="break-all">
          {{
            file.action === 'delete'
              ? t('chat.rollbackConfirm.delete')
              : t('chat.rollbackConfirm.overwrite')
          }}
          <code>{{ file.path }}</code>
        </li>
      </ul>
      <label class="flex items-center gap-2">
        <input v-model="confirmed" type="checkbox" :disabled="rollingBack" />
        {{ t('chat.rollbackConfirm.confirm') }}
      </label>
    </div>

    <template #footer>
      <PButton :disabled="rollingBack" @click="emit('close')">
        {{ t('chat.rollbackConfirm.cancel') }}
      </PButton>

      <div class="flex items-center gap-2">
        <PButton
          v-if="canRestoreFiles"
          :disabled="rollingBack || needsConfirmation"
          @click="apply('code')"
        >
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
          :disabled="rollingBack || needsConfirmation"
          @click="apply('both')"
        >
          {{ t('chat.rollbackConfirm.both') }}
        </PButton>
      </div>
    </template>
  </PModal>
</template>
