<script setup lang="ts">
import type { ChatModelRef } from '../../../shared/chat/chat.js'
import { useHotkey } from '@tanstack/vue-hotkeys'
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
  chatSessions,
  chatStreaming,
  chatThinkingSupported,
  modelValueOf,
  openChat,
  openDraft,
  sendChat,
  setActiveChat,
  setChatEffort,
  setChatModel,
} from '../../composables/use-chat.js'
import { errorText } from '../../i18n/errors.js'
import ChatParts from './ChatParts.vue'
import ChatUsageBreakdown from './ChatUsageBreakdown.vue'
import ModelSelect from './ModelSelect.vue'

const props = defineProps<{ sessionId?: string; containerId?: string }>()

const router = useRouter()
const { t, n } = useI18n()

// A session page carries no container, and the open conversation outlives navigation, so the
// container comes from the list unless the open conversation is the one on screen.
const currentContainerId = computed(() => {
  if (props.containerId) {
    return props.containerId
  }

  const listed = chatSessions.value.find((entry) => entry.id === props.sessionId)
  const open = activeChat.value?.session

  return listed?.containerId ?? (open && open.id === props.sessionId ? open.containerId : '')
})

// Wraps through the workspace, so Ctrl+W never lands back on the conversation it left
const switchConversation = () => {
  const siblings = chatSessions.value.filter(
    (entry) => entry.containerId === currentContainerId.value,
  )
  const index = siblings.findIndex((entry) => entry.id === props.sessionId)
  const next = siblings[(index + 1) % siblings.length]

  void router.push(next && next.id !== props.sessionId ? `/sessions/${next.id}` : '/')
}

useHotkey('Mod+W', switchConversation, { preventDefault: true })

const currentModel = computed<ChatModelRef | null>(() => activeChat.value?.session.model ?? null)
// Without an id the page is the empty conversation, which exists only until its first message
const isDraft = computed(() => !props.sessionId)
const modelUnavailable = computed(() => !chatCatalogLoading.value && !availableModels.value.length)
const emptyHint = computed(() =>
  !currentModel.value && !modelUnavailable.value ? t('chat.pickModel') : t('chat.empty'),
)

// The streamed reply has no message row yet, so it rides as a synthetic last item: the virtual list then owns every bubble, and its growth keeps the view pinned to the bottom.
const streamingItem = { id: '__streaming__', kind: 'streaming' as const }

const chatItems = computed(() => {
  const messages = activeChat.value?.session.messages ?? []

  return chatStreaming.value ? [...messages, streamingItem] : messages
})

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
// The slider holds the level it was given, so another model's level only shows after a remount
const effortSliderKey = computed(
  () => `${activeChat.value?.session.id}:${modelValueOf(currentModel.value)}`,
)

// One decimal, so a fast reply does not read as "0s"
const durationText = (ms: number) => t('chat.duration', { seconds: (ms / 1000).toFixed(1) })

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

  return null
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

// pxd's own scale runs red at 0 and green at 60, which reads backwards for a budget being spent.
const contextGaugeColors = {
  0: 'var(--color-gray-1000)',
  70: 'var(--color-amber-600)',
  80: 'var(--color-red-600)',
  90: 'var(--color-red-900)',
}

const effortSliderColors = {
  0: 'var(--color-gray-500)',
  1: 'var(--color-blue-600)',
  2: 'var(--color-amber-700)',
  3: 'var(--color-red-800)',
  4: 'linear-gradient(90deg, var(--color-blue-600), var(--color-amber-700), var(--color-red-800))',
}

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
  <section class="relative h-full min-h-0 flex flex-col">
    <header class="flex shrink-0 items-center gap-2 border-b py-2 px-4">
      <h1
        class="min-w-0 flex-1 flex items-center min-h-8 truncate text-sm font-medium text-foreground"
      >
        {{ title }}
      </h1>
    </header>

    <PNote v-if="isDraft && chatCatalog.error" variant="error" class="mx-2 mt-2">
      {{ errorText(chatCatalog.error) }}
    </PNote>

    <PNote v-else-if="isDraft && modelUnavailable" variant="warning" class="mx-2 mt-2">
      {{ t('chat.noModels') }}

      <template #action>
        <PLinkButton href="/settings">{{ t('chat.configure') }}</PLinkButton>
      </template>
    </PNote>

    <PNote v-if="chatError" variant="error" class="mx-2 mt-2">{{ chatError }}</PNote>

    <p
      v-if="!chatLoading && activeChat && !activeChat.session.messages.length && !chatStreaming"
      class="px-4 py-2 text-sm text-foreground-secondary"
    >
      {{ emptyHint }}
    </p>

    <PBubbleGroup
      class="flex-1 min-h-0 px-2 pbs-2 pbe-30"
      :data="[...chatItems]"
      data-key="id"
      :item-size="96"
      :over-scan="3"
    >
      <template #item="{ item }">
        <PBubble
          v-if="item.kind !== 'streaming'"
          :role="item.role"
          :variant="item.role === 'user' ? 'default' : 'ghost'"
        >
          <ChatParts v-if="item.role === 'assistant'" :parts="item.parts" :content="item.content" />
          <template v-else>{{ item.content }}</template>

          <PNote v-if="item.interrupted" variant="warning" class="mt-2">
            {{ t('chat.interrupted') }}
          </PNote>

          <PNote v-else-if="item.error" variant="error" class="mt-2">
            {{ errorText(item.error) }}
          </PNote>

          <template v-if="item.usage || item.durationMs" #footer>
            <div
              class="flex items-center text-[11px] gap-2 text-foreground-secondary ps-2.5 -mbs-1"
            >
              <PTooltip v-if="item.usage">
                <span>
                  {{
                    $t(
                      'chat.tokens',
                      { count: $n(item.usage.totalTokens, 'tokens') },
                      item.usage.totalTokens,
                    )
                  }}
                </span>

                <template #content>
                  <ChatUsageBreakdown :usage="item.usage" />
                </template>
              </PTooltip>

              <template v-if="item.durationMs">
                <span>·</span>
                <span>{{ durationText(item.durationMs) }}</span>
              </template>
            </div>
          </template>
        </PBubble>

        <PBubble v-else role="assistant" variant="ghost">
          <ChatParts v-if="chatParts.length" :parts="chatParts" :content="chatPartial" streaming />
          <PShimmerText
            v-else
            :text="t('chat.thinking')"
            class="text-foreground-secondary leading-relaxed"
            variant="tonic"
          />
        </PBubble>
      </template>
    </PBubbleGroup>

    <div class="shrink-0 p-2">
      <div
        class="border flex max-w-[980px] mx-auto flex-col bg-background-200 rounded-xl p-1 gap-1"
      >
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
            position="top"
            :disabled="chatStreaming"
            :fill-trigger-width="false"
            content-class="w-56 rounded-xl border bg-background-100 p-4 shadow-lg"
          >
            <PButton
              shape="rounded"
              variant="ghost"
              :aria-label="t('chat.effort.current', { level: effortLabel })"
            >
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
                :key="effortSliderKey"
                :colors="effortSliderColors"
                :options="effortOptions"
                :default-value="chatEffort"
                @change="changeEffort"
              />
            </template>
          </PPopover>

          <PTooltip v-if="contextLimit">
            <PGauge :model-value="contextPercent" size="xs" :colors="contextGaugeColors" />

            <template #content>
              <div class="text-xs">
                <div>{{ contextText }}</div>
                <ChatUsageBreakdown v-if="lastUsage" :usage="lastUsage" class="mt-1" />
              </div>
            </template>
          </PTooltip>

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

    <PLoadingMask v-if="chatLoading" :text="t('chat.loading')" />
  </section>
</template>

<style>
.pxd-stick-to-bottom--content {
  --bubble-group-max-width: 960px;
  max-width: var(--bubble-group-max-width);
  margin-inline: auto;
}

.pxd-bubble .pxd-bubble--wrapper {
  max-width: calc(var(--bubble-group-max-width) - 160px);
}
</style>
