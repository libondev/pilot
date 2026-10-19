<script setup lang="ts">
import type { ChatModelRef } from '../../../shared/chat.js'
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import ModelSelect from '../../components/chat/ModelSelect.vue'
import {
  abortChat,
  activeChat,
  chatError,
  chatLoading,
  chatPartial,
  chatStreaming,
  deleteChat,
  initChat,
  openChat,
  sendChat,
  setChatModel,
} from '../../composables/use-chat.js'
import { errorText } from '../../i18n/errors.js'

const route = useRoute('/sessions/[id]')
const router = useRouter()
const { t } = useI18n()

const prompt = ref('')
const scroller = ref<HTMLElement | null>(null)
const deleteOpen = ref(false)
const deleting = ref(false)
const deleteError = ref('')

const currentModel = computed<ChatModelRef | null>(() => activeChat.value?.session.model ?? null)

const scrollToBottom = () => {
  const element = scroller.value

  if (element) {
    element.scrollTop = element.scrollHeight
  }
}

watch([() => activeChat.value?.session.messages.length, chatPartial], () => {
  void nextTick(scrollToBottom)
})

onMounted(async () => {
  await initChat()
  await openChat(route.params.id)
})

watch(
  () => route.params.id,
  (id) => {
    if (id) {
      void openChat(id)
    }
  },
)

const changeModel = (model: ChatModelRef) => {
  void setChatModel(model)
}

const submit = async () => {
  const text = prompt.value.trim()

  if (!text || chatStreaming.value) {
    return
  }

  prompt.value = ''
  await sendChat(text)
}

const onKeydown = (event: KeyboardEvent) => {
  if (event.isComposing) {
    return
  }

  if (event.key === 'Enter' && !event.shiftKey) {
    event.preventDefault()
    void submit()
  }
}

const stop = () => {
  void abortChat()
}

const openDelete = () => {
  deleteOpen.value = true
  deleteError.value = ''
}

const confirmDelete = async () => {
  const id = activeChat.value?.session.id

  if (!id) {
    return
  }

  deleting.value = true
  deleteError.value = ''

  try {
    await deleteChat(id)
    deleteOpen.value = false
    await router.push('/')
  } catch (cause) {
    deleteError.value = errorText(cause)
  } finally {
    deleting.value = false
  }
}
</script>

<template>
  <section class="h-full min-h-0 flex flex-col">
    <header class="flex shrink-0 items-center gap-2 border-b px-4 py-2">
      <h1 class="min-w-0 flex-1 truncate text-sm font-medium text-foreground">
        {{ activeChat?.session.title || t('chat.untitled') }}
      </h1>

      <div class="w-48 shrink-0 sm:w-64">
        <ModelSelect
          :model-value="currentModel"
          :disabled="chatStreaming"
          @update:model-value="changeModel"
        />
      </div>

      <PButton
        icon
        variant="ghost"
        size="sm"
        :disabled="chatStreaming"
        :aria-label="t('chat.delete')"
        :title="t('chat.delete')"
        @click="openDelete"
      >
        <ITablerTrash />
      </PButton>
    </header>

    <div ref="scroller" class="flex-1 min-h-0 overflow-y-auto px-4 py-5 space-y-4">
      <PNote v-if="chatError" variant="error">{{ chatError }}</PNote>

      <div
        v-for="message in activeChat?.session.messages ?? []"
        :key="message.id"
        class="flex"
        :class="message.role === 'user' ? 'justify-end' : 'justify-start'"
      >
        <div
          class="max-w-[85%] rounded-lg px-3 py-2 text-sm whitespace-pre-wrap break-words"
          :class="
            message.role === 'user'
              ? 'bg-primary text-primary-foreground'
              : 'bg-background-200 text-foreground'
          "
        >
          <template v-if="message.content">{{ message.content }}</template>

          <PNote v-if="message.error" variant="error" size="sm" class="mt-2">
            {{ errorText(message.error) }}
          </PNote>

          <div v-if="message.usage" class="mt-1 text-[11px] opacity-60">
            {{ message.usage.totalTokens }} tokens
          </div>
        </div>
      </div>

      <div v-if="chatStreaming" class="flex justify-start">
        <div
          class="max-w-[85%] rounded-lg bg-background-200 px-3 py-2 text-sm whitespace-pre-wrap break-words text-foreground"
        >
          {{ chatPartial || t('chat.thinking') }}
        </div>
      </div>

      <p
        v-if="!chatLoading && activeChat && !activeChat.session.messages.length && !chatStreaming"
        class="text-sm text-foreground-secondary"
      >
        {{ t('chat.empty') }}
      </p>

      <p v-if="chatLoading" class="text-sm text-foreground-secondary">{{ t('chat.loading') }}</p>
    </div>

    <div class="shrink-0 border-t p-3">
      <div class="flex items-end gap-2">
        <textarea
          v-model="prompt"
          rows="3"
          :placeholder="t('chat.placeholder')"
          class="min-h-10 flex-1 resize-none rounded-md border bg-transparent px-3 py-2 text-sm text-foreground outline-none placeholder:text-foreground-secondary focus:border-primary"
          @keydown="onKeydown"
        />

        <PButton v-if="chatStreaming" variant="error" @click="stop">
          {{ t('chat.stop') }}
        </PButton>

        <PButton v-else variant="primary" :disabled="!prompt.trim() || !activeChat" @click="submit">
          {{ t('chat.send') }}
        </PButton>
      </div>
    </div>

    <PModal v-model="deleteOpen" :title="t('chat.deleteTitle')" width="28rem" closeable>
      <p class="text-sm text-foreground">{{ t('chat.deleteDescription') }}</p>

      <PNote v-if="deleteError" variant="error" class="mt-3">{{ deleteError }}</PNote>

      <template #footer>
        <PButton :disabled="deleting" @click="deleteOpen = false">
          {{ t('chat.cancel') }}
        </PButton>

        <PButton variant="error" :loading="deleting" @click="confirmDelete">
          {{ t('chat.deleteConfirm') }}
        </PButton>
      </template>
    </PModal>
  </section>
</template>
