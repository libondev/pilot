<script setup lang="ts">
import type { ChatModelRef } from '../../../shared/chat/chat.js'
import PaperAirplaneIcon from '@gdsicon/vue/paper-airplane'
import PauseCircleIcon from '@gdsicon/vue/pause-circle'
import { computed } from 'vue'
import { chatCatalog } from '../../composables/chat/catalog.js'
import { chatComposer, composerEditing } from '../../composables/chat/composer.js'
import { abortChat, setChatModel } from '../../composables/chat/conversations.js'
import { activeChat, chatCompacting, chatStreaming } from '../../composables/chat/state.js'
import { useChatContext } from '../../composables/chat/use-chat-context.js'
import ChatContextUsage from './ChatContextUsage.vue'
import ChatModelSelect from './ChatModelSelect.vue'

/** The composer is the input surface of the open conversation: the message box, the model picker
 * (which carries the effort slider) and the context gauge. Sending is emitted, so the page owns
 * the navigation that a conversation's first message triggers. */
const emit = defineEmits<{ send: [text: string]; cancelEdit: [] }>()

const { t } = useI18n()

const currentModel = computed(() => activeChat.value?.session.model)

// The gauge of the conversation this composer belongs to, not of whatever happens to be open
const {
  limit: contextLimit,
  measured,
  estimated,
  used: contextUsed,
  percent: contextPercent,
} = useChatContext(
  () => activeChat.value?.session,
  () => chatCatalog.value.models,
)

const sendBtnDisabled = computed(() => {
  if (!currentModel.value) {
    return true
  }

  // The button is the stop button while a run is in flight, so it has to stay clickable
  if (chatStreaming.value) {
    return false
  }

  if (chatCompacting.value) {
    return true
  }

  return !chatComposer.value.trim()
})

const changeModel = (model: ChatModelRef) => {
  void setChatModel(model)
}

const submit = () => {
  const text = chatComposer.value.trim()

  if (!text || !currentModel.value || chatStreaming.value || chatCompacting.value) {
    return
  }

  emit('send', text)
}

const onAction = () => {
  if (chatStreaming.value) {
    void abortChat()

    return
  }

  submit()
}

const onKeydown = (event: KeyboardEvent) => {
  if (event.isComposing) {
    return
  }

  // Esc leaves edit mode; the composer is borrowed while a prompt is being rewritten
  if (event.key === 'Escape' && composerEditing.value) {
    event.preventDefault()
    emit('cancelEdit')

    return
  }

  if (event.key === 'Enter' && !event.shiftKey) {
    event.preventDefault()
    submit()
  }
}
</script>

<template>
  <div class="border flex flex-col bg-background-200 rounded-xl p-1 gap-1">
    <div
      v-if="composerEditing"
      class="flex items-center gap-1 rounded-lg border bg-background-100 ps-2 pe-1 py-1 text-xs text-foreground-secondary"
    >
      <span class="flex-1 truncate">{{ t('chat.editingNotice') }}</span>

      <PButton
        icon
        size="xxs"
        variant="ghost"
        :title="t('chat.editCancel')"
        @click="emit('cancelEdit')"
      >
        <ITablerX />
      </PButton>
    </div>

    <textarea
      v-model="chatComposer"
      rows="3"
      :placeholder="t('chat.placeholder')"
      class="min-h-10 w-full flex-1 resize-none rounded-lg border bg-background-100 p-2 text-sm text-foreground outline-none placeholder:text-foreground-secondary focus:border-primary"
      @keydown="onKeydown"
    />

    <div class="flex items-center gap-1">
      <ChatModelSelect :model-value="currentModel" @update:model-value="changeModel" />

      <ChatContextUsage
        :usage="measured"
        :estimated="estimated"
        :used="contextUsed"
        :total="contextLimit"
        :percent="contextPercent"
      />

      <div class="flex-1" />

      <PButton
        icon
        class="rounded-br-lg"
        :variant="chatStreaming ? 'ghost' : 'primary'"
        :class="{ 'text-red-900 bg-red-200 hover:bg-red-400': chatStreaming }"
        :title="chatStreaming ? t('chat.stop') : t('chat.send')"
        :disabled="sendBtnDisabled"
        @click="onAction"
      >
        <PauseCircleIcon v-if="chatStreaming" />
        <PaperAirplaneIcon v-else />
      </PButton>
    </div>
  </div>
</template>
