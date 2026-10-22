<script setup lang="ts">
import type { ChatModelRef } from '../../../shared/chat/chat.js'
import { computed, onMounted, onUnmounted, watch } from 'vue'
import { useRouter } from 'vue-router'
import { chatThinkingLevels, isChatThinkingLevel } from '../../../shared/chat/chat.js'
import {
  abortChat,
  activeChat,
  availableModels,
  chatCatalog,
  chatCatalogLoading,
  chatComposer,
  chatContainers,
  chatEffort,
  chatError,
  chatLoading,
  chatPartial,
  chatParts,
  chatStreaming,
  chatThinkingSupported,
  openChat,
  openDraft,
  sendChat,
  setActiveChat,
  setChatEffort,
  setChatModel,
} from '../../composables/use-chat.js'
import { errorText } from '../../i18n/errors.js'
import ChatParts from './ChatParts.vue'
import ModelSelect from './ModelSelect.vue'

const props = defineProps<{ sessionId?: string; containerId?: string }>()

const router = useRouter()
const { t } = useI18n()

const currentModel = computed<ChatModelRef | null>(() => activeChat.value?.session.model ?? null)
// Without an id the page is the empty conversation, which exists only until its first message
const isDraft = computed(() => !props.sessionId)
const modelUnavailable = computed(() => !chatCatalogLoading.value && !availableModels.value.length)
const emptyHint = computed(() =>
  !currentModel.value && !modelUnavailable.value ? t('chat.pickModel') : t('chat.empty'),
)

// A draft has no title yet, so the header names the workspace it is about to be filed under.
const container = computed(() =>
  chatContainers.value.find((entry) => entry.id === props.containerId),
)
const title = computed(() => {
  const name = container.value

  return (
    activeChat.value?.session.title ||
    (name ? (name.kind === 'default' ? t('chat.defaultWorkspace') : name.name) : '') ||
    t('chat.untitled')
  )
})

const open = (id: string | undefined) => {
  if (!id) {
    openDraft(props.containerId)

    return
  }

  // The conversation the first message just started is already open, and reloading it would only
  // flash the loading state over the reply. It still has to be reported: the draft page that
  // started it reported no conversation at all.
  if (activeChat.value?.session.id === id) {
    setActiveChat(id)

    return
  }

  void openChat(id)
}

onMounted(() => open(props.sessionId))
onUnmounted(() => setActiveChat(null))
watch([() => props.sessionId, () => props.containerId], ([id]) => open(id))

const changeModel = (model: ChatModelRef) => {
  void setChatModel(model)
}

const effortOptions = computed(() =>
  chatThinkingLevels.map((level) => ({ label: t(`chat.effort.${level}`), value: level })),
)
const effortLabel = computed(() => t(`chat.effort.${chatEffort.value}`))

// One decimal, so a fast reply does not read as "0s"
const durationText = (ms: number) => t('chat.duration', { seconds: (ms / 1000).toFixed(1) })

// The slider keeps the level it is showing; the stored one is only the starting point, and a save
// is what the button reads back.
const changeEffort = (value: string | number) => {
  if (isChatThinkingLevel(value)) {
    void setChatEffort(value)
  }
}

const submit = async () => {
  const text = chatComposer.value.trim()

  if (!text || !currentModel.value || chatStreaming.value) {
    return
  }

  // sendChat clears the box itself, as soon as the message is on its way
  const id = await sendChat(text)

  // The first message creates the conversation, so the empty page has to give the URL up
  if (id && isDraft.value) {
    await router.push(`/sessions/${id}`)
  }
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
</script>

<template>
  <section class="h-full min-h-0 flex flex-col">
    <header class="flex shrink-0 items-center gap-2 border-b py-2 px-4">
      <h1
        class="min-w-0 flex-1 flex items-center min-h-8 truncate text-sm font-medium text-foreground"
      >
        {{ title }}
      </h1>
    </header>

    <PBubbleGroup class="flex-1 min-h-0 p-2">
      <PNote v-if="isDraft && chatCatalog.error" variant="error">
        {{ errorText(chatCatalog.error) }}
      </PNote>

      <PNote v-else-if="isDraft && modelUnavailable" variant="warning">
        {{ t('chat.noModels') }}

        <template #action>
          <PLinkButton href="/settings">{{ t('chat.configure') }}</PLinkButton>
        </template>
      </PNote>

      <PNote v-if="chatError" variant="error">{{ chatError }}</PNote>

      <PBubble
        v-for="message in activeChat?.session.messages ?? []"
        :key="message.id"
        :role="message.role"
        :variant="message.role === 'user' ? 'default' : 'ghost'"
      >
        <ChatParts
          v-if="message.role === 'assistant'"
          :parts="message.parts"
          :content="message.content"
        />
        <template v-else>{{ message.content }}</template>

        <PNote v-if="message.interrupted" variant="warning" class="mt-2">
          {{ t('chat.interrupted') }}
        </PNote>

        <PNote v-else-if="message.error" variant="error" class="mt-2">
          {{ errorText(message.error) }}
        </PNote>

        <template v-if="message.usage || message.durationMs" #footer>
          <div class="flex items-center text-[11px] gap-2 text-foreground-secondary ps-2.5 -mbs-1">
            <span v-if="message.usage">
              {{
                $t('chat.tokens', { count: message.usage.totalTokens }, message.usage.totalTokens)
              }}
            </span>

            <template v-if="message.durationMs">
              <span>·</span>
              <span>{{ durationText(message.durationMs) }}</span>
            </template>
          </div>
        </template>
      </PBubble>

      <PBubble v-if="chatStreaming" role="assistant" variant="ghost">
        <ChatParts v-if="chatParts.length" :parts="chatParts" :content="chatPartial" streaming />
        <PShimmerText
          v-else
          :text="t('chat.thinking')"
          class="text-foreground-secondary"
          variant="tonic"
        />
      </PBubble>

      <p
        v-if="!chatLoading && activeChat && !activeChat.session.messages.length && !chatStreaming"
        class="text-sm text-foreground-secondary"
      >
        {{ emptyHint }}
      </p>

      <p v-if="chatLoading" class="text-sm text-foreground-secondary">{{ t('chat.loading') }}</p>
    </PBubbleGroup>

    <div class="shrink-0 p-2">
      <div class="border flex flex-col bg-background-200 rounded-xl p-1 gap-1">
        <textarea
          v-model="chatComposer"
          rows="3"
          :placeholder="t('chat.placeholder')"
          class="min-h-10 w-full flex-1 resize-none rounded-lg border bg-background-100 p-2 text-sm text-foreground outline-none placeholder:text-foreground-secondary focus:border-primary"
          @keydown="onKeydown"
        />

        <div class="flex items-center gap-1">
          <ModelSelect
            :disabled="chatStreaming"
            :model-value="currentModel"
            @update:model-value="changeModel"
          />

          <PPopover
            v-if="chatThinkingSupported"
            trigger="click"
            position="top-start"
            :disabled="chatStreaming"
            :fill-trigger-width="false"
            content-class="w-56 rounded-xl border bg-background-100 p-4 shadow-lg"
          >
            <PButton variant="ghost" :aria-label="t('chat.effort.current', { level: effortLabel })">
              <template #prefix>
                <ITablerBrain class="size-3.5" />
              </template>
              {{ effortLabel }}
            </PButton>

            <template #content>
              <div class="mb-2 text-xs text-foreground-secondary">
                {{ t('chat.effort.label') }}
              </div>

              <PEffortSlider
                :key="activeChat?.session.id"
                :default-value="chatEffort"
                :options="effortOptions"
                @change="changeEffort"
              />
            </template>
          </PPopover>

          <div class="flex-1" />

          <PButton v-if="chatStreaming" variant="error" @click="stop">
            {{ t('chat.stop') }}
          </PButton>

          <PButton
            v-else
            variant="primary"
            :disabled="!chatComposer.trim() || !currentModel"
            @click="submit"
          >
            {{ t('chat.send') }}
          </PButton>
        </div>
      </div>
    </div>
  </section>
</template>
