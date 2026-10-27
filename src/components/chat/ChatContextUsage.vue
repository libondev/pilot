<script setup lang="ts">
import type { ChatCompactionOutcome, ChatUsage } from '../../../shared/chat/chat.js'
import { computed, shallowRef } from 'vue'
import { useI18n } from 'vue-i18n'
import { compactChat } from '../../composables/chat/conversations.js'
import { activeDraft, chatCompacting, chatStreaming } from '../../composables/chat/state.js'

const props = defineProps<{
  usage?: Readonly<ChatUsage>
  estimated?: boolean
  used?: number
  total?: number
  percent?: number
}>()

const { t, n } = useI18n()

const contextPercent = computed(() => props.percent ?? 0)

// Translated here rather than in the composer: this is the only reader of the sentence, and the
// numbers it interpolates are the same ones the gauge draws
const contextText = computed(() => {
  const values = {
    used: n(props.used ?? 0, 'tokens'),
    limit: n(props.total ?? 0, 'tokens'),
    percent: contextPercent.value.toFixed(1),
  }

  return props.estimated ? t('chat.contextUsageEstimated', values) : t('chat.contextUsage', values)
})

const contextGaugeColors = {
  0: 'var(--color-gray-1000)',
  70: 'var(--color-amber-600)',
  80: 'var(--color-red-600)',
  90: 'var(--color-red-900)',
}

const data = computed(() => {
  const context = props.usage?.context

  if (!context) {
    return []
  }

  return [
    { name: t('chat.context.systemPrompt'), tokens: context.systemPrompt },
    { name: t('chat.context.tools'), tokens: context.tools },
    { name: t('chat.context.messages'), tokens: context.messages },
    { name: t('chat.context.output'), tokens: props.usage?.output ?? 0 },
  ].filter((segment) => segment.tokens > 0)
})

const cacheHitRate = computed(() => {
  const usage = props.usage

  if (!usage) {
    return undefined
  }

  const prompt = usage.input + usage.cacheRead + usage.cacheWrite

  return prompt > 0 ? ((usage.cacheRead / prompt) * 100).toFixed(1) : undefined
})

const compaction = shallowRef<Promise<ChatCompactionOutcome | 'failed' | null>>()

const busy = computed(() => activeDraft.value || chatStreaming.value || chatCompacting.value)

const hintText = (status: 'idle' | 'pending' | 'success' | 'error', value: unknown) => {
  if (status === 'pending') {
    return t('chat.context.compacting')
  }

  if (status === 'error' || value === 'failed') {
    return t('chat.context.compactFailed')
  }

  return value === 'compacted' ? t('chat.context.compacted') : t('chat.context.compactNoop')
}

const compact = () => {
  compaction.value = compactChat()
}
</script>

<template>
  <PPopover
    position="top"
    trigger="click"
    content-class="p-2 bg-background-100 shadow-border-menu rounded-xl text-xs w-52"
  >
    <PButton variant="ghost" icon>
      <PGauge :model-value="contextPercent" size="xs" :colors="contextGaugeColors" />
    </PButton>

    <template v-if="total" #content>
      <div class="text-xs">{{ contextText }}</div>

      <div v-if="cacheHitRate" class="text-xs text-foreground-secondary">
        {{ t('chat.cacheHitRate', { percent: cacheHitRate }) }}
      </div>

      <div v-if="estimated" class="text-xs my-0.5 text-foreground-secondary">
        {{ t('chat.context.estimated') }}
      </div>

      <PContextUsage
        v-if="data.length"
        size="sm"
        class="min-w-40 mbs-1"
        :data="data"
        :total="total"
      />

      <div class="border-t mbs-2 pbs-2 px-2 -mx-2">
        <PHint :promise="compaction" :duration="3000" class="w-full">
          <PButton size="sm" full-width :disabled="busy" @click="compact">
            {{ t('chat.context.compact') }}
          </PButton>

          <template #content="{ status, value }">{{ hintText(status, value) }}</template>
        </PHint>
      </div>
    </template>
  </PPopover>
</template>
