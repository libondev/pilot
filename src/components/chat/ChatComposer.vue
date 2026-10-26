<script setup lang="ts">
import type { ChatModelRef } from '../../../shared/chat/chat.js'
import PaperAirplaneIcon from '@gdsicon/vue/paper-airplane'
import PauseCircleIcon from '@gdsicon/vue/pause-circle'
import { computed } from 'vue'
import { chatCatalog } from '../../composables/chat/catalog.js'
import { chatComposer } from '../../composables/chat/composer.js'
import { abortChat, setChatModel } from '../../composables/chat/conversations.js'
import { activeChat, chatStreaming } from '../../composables/chat/state.js'
import ChatUsageBreakdown from './ChatUsageBreakdown.vue'
import ModelSelect from './ModelSelect.vue'

/** The composer is the input surface of the open conversation: the message box, the model picker
 * (which carries the effort slider) and the context gauge. Sending is emitted, so the page owns
 * the navigation that a conversation's first message triggers. */
const emit = defineEmits<{ send: [text: string] }>()

const { t, n } = useI18n()

const currentModel = computed<ChatModelRef | null>(() => activeChat.value?.session.model ?? null)

// The window the request is measured against, already defaulted in the main process.
const contextLimit = computed(() => {
  const ref = currentModel.value

  if (!ref) {
    return 0
  }

  const choice = chatCatalog.value.models.find(
    (entry) => entry.providerId === ref.providerId && entry.modelId === ref.modelId,
  )

  return choice?.contextWindow ?? 0
})

// What the model last saw plus what it answered, which is the context the next turn starts from.
const lastUsage = computed(() => {
  const messages = activeChat.value?.session.messages ?? []

  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const usage = messages[index]?.usage

    if (usage) {
      return usage
    }
  }

  return undefined
})

const contextUsed = computed(() => lastUsage.value?.totalTokens ?? 0)

const contextPercent = computed(() =>
  contextLimit.value > 0 ? (contextUsed.value / contextLimit.value) * 100 : 0,
)

const contextText = computed(() =>
  t('chat.contextUsage', {
    used: n(contextUsed.value, 'tokens'),
    limit: n(contextLimit.value, 'tokens'),
    percent: contextPercent.value.toFixed(1),
  }),
)

const sendBtnDisabled = computed(() => {
  if (!currentModel.value) {
    return true
  }

  if (chatStreaming.value) {
    return false
  }

  return !chatComposer.value.trim()
})

const changeModel = (model: ChatModelRef) => {
  void setChatModel(model)
}

const submit = () => {
  const text = chatComposer.value.trim()

  if (!text || !currentModel.value || chatStreaming.value) {
    return
  }

  emit('send', text)
}

const onKeydown = (event: KeyboardEvent) => {
  if (event.isComposing) {
    return
  }

  if (event.key === 'Enter' && !event.shiftKey) {
    event.preventDefault()
    submit()
  }
}

const stop = () => {
  void abortChat()
}
</script>

<template>
  <div class="border flex flex-col bg-background-200 rounded-xl p-1 gap-1">
    <textarea
      v-model="chatComposer"
      rows="3"
      :placeholder="t('chat.placeholder')"
      class="min-h-10 w-full flex-1 resize-none rounded-lg border bg-background-100 p-2 text-sm text-foreground outline-none placeholder:text-foreground-secondary focus:border-primary"
      @keydown="onKeydown"
    />

    <div class="flex items-center gap-1">
      <ModelSelect :model-value="currentModel" @update:model-value="changeModel" />

      <ChatUsageBreakdown
        :usage="lastUsage"
        :total="contextLimit"
        :contextText="contextText"
        :context-percent="contextPercent"
      />

      <div class="flex-1" />

      <PButton
        icon
        variant="ghost"
        :class="{ 'text-red-900': chatStreaming }"
        :title="chatStreaming ? t('chat.stop') : t('chat.send')"
        :disabled="sendBtnDisabled"
        @click="submit"
      >
        <PauseCircleIcon v-if="chatStreaming" />
        <PaperAirplaneIcon v-else />
      </PButton>
    </div>
  </div>
</template>
