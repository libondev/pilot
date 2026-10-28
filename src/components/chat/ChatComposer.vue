<script setup lang="ts">
import type { ChatModelRef } from '../../../shared/chat/chat.js'
import { computed } from 'vue'
import ITablerHourglass from '~icons/tabler/hourglass'
import ITablerInbox from '~icons/tabler/inbox'
import ITablerPlayerStopFilled from '~icons/tabler/player-stop-filled'
import ITablerSend from '~icons/tabler/send'
import { chatCatalog } from '../../composables/chat/catalog.js'
import { chatComposer, composerEditing } from '../../composables/chat/composer.js'
import { abortChat, setChatModel } from '../../composables/chat/conversations.js'
import {
  activeChat,
  chatCompacting,
  chatQueue,
  chatStreaming,
  removeQueuedMessage,
} from '../../composables/chat/state.js'
import { useChatContext } from '../../composables/chat/use-chat-context.js'
import { appSettings, setSetting } from '../../composables/use-app-settings.js'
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
  compressible: contextCompressible,
} = useChatContext(
  () => activeChat.value?.session,
  () => chatCatalog.value.models,
)

const sendBtnDisabled = computed(() => {
  if (!currentModel.value || chatCompacting.value) {
    return true
  }

  // While a reply streams the button sends by the chosen mode, which still needs text
  return !chatComposer.value.trim()
})

const mainButtonProps = computed(() => ({
  icon: true,
  class: chatStreaming.value ? 'text-red-900 bg-red-200 hover:bg-red-400' : '',
  disabled: mainIsStop.value ? false : sendBtnDisabled.value,
}))

const actionIcon = computed(() =>
  appSettings.value.sendMode === 'queue' && chatStreaming.value && chatComposer.value.trim()
    ? ITablerHourglass
    : ITablerSend,
)

// Only the two modes are options: stopping lives in the menu's footer slot, where selecting it
// cannot pollute the controlled model value
const modeOptions = computed(() => [
  {
    label: t('chat.mode.queue'),
    value: 'queue',
    description: t('chat.mode.queueDescription'),
  },
  {
    label: t('chat.mode.interject'),
    value: 'interject',
    description: t('chat.mode.interjectDescription'),
  },
])

const onModeChange = (value: unknown) => {
  if (value === 'queue' || value === 'interject') {
    void setSetting('sendMode', value)
  }
}

const submit = () => {
  if (sendBtnDisabled.value) {
    return
  }

  emit('send', chatComposer.value.trim())
}

// While a reply streams and the box is empty, the primary button is Stop; typing turns it back into
// a send, which goes by the chosen mode
const mainIsStop = computed(() => chatStreaming.value && !chatComposer.value.trim())

const onMainClick = () => {
  if (mainIsStop.value) {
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
    <div v-if="chatQueue.length" class="flex flex-col gap-1">
      <div
        v-for="item in chatQueue"
        :key="item.id"
        class="flex items-center gap-1.5 rounded-lg border bg-background-100 ps-2 pe-1 py-1 text-xs"
      >
        <ITablerInbox class="shrink-0 text-foreground-secondary" />

        <span class="flex-1 truncate">{{ item.text }}</span>

        <PButton
          icon
          size="xxs"
          variant="ghost"
          :title="t('chat.queueRemove')"
          @click="removeQueuedMessage(item.id)"
        >
          <ITablerX />
        </PButton>
      </div>
    </div>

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
      <ChatModelSelect :model-value="currentModel" @update:model-value="setChatModel" />

      <ChatContextUsage
        :usage="measured"
        :estimated="estimated"
        :used="contextUsed"
        :total="contextLimit"
        :percent="contextPercent"
        :compressible="contextCompressible"
      />

      <div class="flex-1" />

      <PSplitButton
        position="top-end"
        :options="modeOptions"
        :model-value="appSettings.sendMode"
        :main-button-props="mainButtonProps"
        @change="onModeChange"
        @main-click="onMainClick"
      >
        <component :is="mainIsStop ? ITablerPlayerStopFilled : actionIcon" />
      </PSplitButton>
    </div>
  </div>
</template>
