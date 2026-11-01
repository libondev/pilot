<script setup lang="ts">
import type { ChatCompactionOutcome } from '../../../shared/chat/chat.js'
import { computed, onBeforeUnmount, shallowRef } from 'vue'
import { useI18n } from 'vue-i18n'
import { chatCatalog } from '../../composables/chat/catalog.js'
import { useChatContext } from '../../composables/chat/use-chat-context.js'
import { useChatSessionContext } from '../../contexts/chat-session.js'

const { t, n, locale } = useI18n()

const chat = useChatSessionContext()
const {
  chat: activeChat,
  draft: activeDraft,
  streaming: chatStreaming,
  compacting: chatCompacting,
} = chat

// The gauge of the conversation this composer belongs to, not of whatever happens to be open
const { limit, measured, estimated, used, percent, cost } = useChatContext(
  () => activeChat.value?.session,
  () => chatCatalog.value.models,
)

/**
 * Whether to offer the action at all. This is a necessary condition, not the verdict: the cut keeps
 * the newest turn, pays the summary out of the budget and refuses a cut that saves less than it
 * costs, and that plan lives in the main process. Offering the click costs one round trip; the
 * answer it comes back with is exact.
 */
const canOfferCompact = computed(() => {
  const session = activeChat.value?.session
  const point = session?.compaction
  const prompts = (session?.messages ?? []).filter(
    (message) =>
      message.role === 'user' &&
      (!point || Date.parse(message.createdAt) > Date.parse(point.compactedAt)),
  )

  return prompts.length > 1
})

// The arc fills as the window fills — it is a gauge, not a battery — while the number beside it is
// what is left, which is the figure a user acts on
const remainingPercent = computed(() => Math.max(0, 100 - percent.value))

// Translated here rather than in the composer: this is the only reader of the sentence, and the
// numbers it interpolates are the same ones the gauge draws
const contextText = computed(() => {
  const values = {
    used: n(used.value, 'tokens'),
    limit: n(limit.value, 'tokens'),
    percent: remainingPercent.value.toFixed(1),
  }

  // A stopped reply may hold no measurement at all, and 0 would read as an empty context
  if (!measured.value && !estimated.value) {
    return t('chat.contextUsageUnknown', values)
  }

  return estimated.value ? t('chat.contextUsageEstimated', values) : t('chat.contextUsage', values)
})

// Keyed on what is used, the way the arc is drawn: the colour leaves the neutral band once the
// window starts filling up, and turns red before it is full
const contextGaugeColors = {
  0: 'var(--color-gray-1000)',
  70: 'var(--color-amber-600)',
  80: 'var(--color-red-600)',
  90: 'var(--color-red-900)',
}

// Four decimals because one reply on a cheap model is fractions of a cent
const costFormat = computed(
  () =>
    new Intl.NumberFormat(locale.value, {
      style: 'currency',
      currency: 'USD',
      maximumFractionDigits: 4,
    }),
)

const formatCost = (value: number) => costFormat.value.format(value)

const data = computed(() => {
  const context = measured.value?.context

  if (!context) {
    return []
  }

  return [
    { name: t('chat.context.systemPrompt'), tokens: context.systemPrompt },
    { name: t('chat.context.skills'), tokens: context.skills },
    { name: t('chat.context.tools'), tokens: context.tools },
    { name: t('chat.context.messages'), tokens: context.messages },
    { name: t('chat.context.output'), tokens: measured.value?.output ?? 0 },
  ].filter((segment) => segment.tokens > 0)
})

const cacheHitRate = computed(() => {
  const usage = measured.value

  if (!usage) {
    return undefined
  }

  const prompt = usage.input + usage.cacheRead + usage.cacheWrite

  return prompt > 0 ? ((usage.cacheRead / prompt) * 100).toFixed(1) : undefined
})

const compaction = shallowRef<Promise<ChatCompactionOutcome | 'failed' | null>>()
const compactionHint = shallowRef('')

let hideTimer: ReturnType<typeof setTimeout> | undefined
let promiseToken = 0

/** What the last attempt did, in one line. `null` means it never ran: the action was disabled. */
const hintOf = (outcome: ChatCompactionOutcome | 'failed' | null) => {
  switch (outcome) {
    case 'compacted':
      return t('chat.context.compacted')
    case 'nothing-to-cut':
      return t('chat.context.compactNoCut')
    case 'not-worth-cutting':
      return t('chat.context.compactNotWorth')
    case 'failed':
      return t('chat.context.compactFailed')
    default:
      return ''
  }
}

const busy = computed(() => activeDraft.value || chatStreaming.value || chatCompacting.value)

const compactContext = () => {
  const token = ++promiseToken
  clearTimeout(hideTimer)
  compactionHint.value = t('chat.context.compacting')
  compaction.value = chat.compact()

  compaction.value.then(
    (value) => {
      if (token !== promiseToken) {
        return
      }

      compactionHint.value = hintOf(value)
      clearCompactHint()
    },
    () => {
      if (token !== promiseToken) {
        return
      }

      compactionHint.value = t('chat.context.compactFailed')
      clearCompactHint()
    },
  )
}

function clearCompactHint() {
  hideTimer = setTimeout(() => {
    compactionHint.value = ''
  }, 2000)
}

onBeforeUnmount(() => {
  clearTimeout(hideTimer)
  promiseToken++
})
</script>

<template>
  <PPopover
    trigger="click"
    position="top-end"
    content-class="p-2 bg-background-100 shadow-border-menu rounded-xl text-xs w-56"
  >
    <PButton variant="ghost" icon>
      <PGauge :model-value="percent" size="xs" :colors="contextGaugeColors" />
    </PButton>

    <template v-if="limit" #content>
      <div class="text-xs">{{ contextText }}</div>

      <div v-if="cacheHitRate" class="text-xs mbs-1 text-foreground-secondary">
        {{ t('chat.cacheHitRate', { percent: cacheHitRate }) }}
      </div>

      <div v-if="cost" class="text-xs mbs-1 text-foreground-secondary">
        <span v-if="measured?.cost !== undefined"
          >{{ t('chat.costTurn', { cost: formatCost(measured.cost) }) }} ·
        </span>
        {{ t('chat.costTotal', { cost: formatCost(cost) }) }}
      </div>

      <div v-if="estimated" class="text-xs my-1 text-foreground-secondary">
        {{ t('chat.context.estimated') }}
      </div>

      <PContextUsage v-if="data.length" class="min-w-40 mbs-1" :data="data" :total="limit" />

      <div v-if="canOfferCompact" class="border-t mbs-2 pbs-2 px-2 -mx-2">
        <div v-if="compactionHint" class="text-xs mbe-1 text-foreground-secondary">
          {{ compactionHint }}
        </div>

        <PButton full-width :disabled="busy" @click="compactContext">
          {{ t('chat.context.compact') }}
        </PButton>
      </div>
    </template>
  </PPopover>
</template>
