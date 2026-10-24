<script setup lang="ts">
import type { ChatModelRef } from '../../../shared/chat/chat.js'
import { computed } from 'vue'
import { chatThinkingLevels, isChatThinkingLevel } from '../../../shared/chat/chat.js'
import { chatCatalog, chatThinkingSupported, modelValueOf } from '../../composables/chat/catalog.js'
import { chatComposer } from '../../composables/chat/composer.js'
import { abortChat, setChatEffort, setChatModel } from '../../composables/chat/conversations.js'
import { activeChat, chatEffort, chatStreaming } from '../../composables/chat/state.js'
import ChatUsageBreakdown from './ChatUsageBreakdown.vue'
import ModelSelect from './ModelSelect.vue'

/** The composer is the input surface of the open conversation: the message box, the model and
 * effort pickers and the context gauge. Sending is emitted, so the page owns the navigation that
 * a conversation's first message triggers. */
const emit = defineEmits<{ send: [text: string] }>()

const { t, n } = useI18n()

const currentModel = computed<ChatModelRef | null>(() => activeChat.value?.session.model ?? null)

const effortOptions = computed(() =>
  chatThinkingLevels.map((level) => ({ label: t(`chat.effort.${level}`), value: level })),
)
const effortLabel = computed(() => t(`chat.effort.${chatEffort.value}`))
// The slider holds the level it was given, so another model's level only shows after a remount
const effortSliderKey = computed(
  () => `${activeChat.value?.session.id}:${modelValueOf(currentModel.value)}`,
)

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
  <div class="shrink-0 p-2">
    <div class="border flex max-w-[980px] mx-auto flex-col bg-background-200 rounded-xl p-1 gap-1">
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
              <ChatUsageBreakdown
                v-if="lastUsage"
                :usage="lastUsage"
                :total="contextLimit"
                class="mt-1"
              />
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
</template>
