<script setup lang="ts">
import type { ChatCompactionOutcome } from '../../../shared/chat/chat.js'
import PPopover from 'pxd/components/popover'
import { computed, onBeforeUnmount, shallowRef } from 'vue'
import { useI18n } from 'vue-i18n'
import { chatCatalog } from '../../composables/chat/catalog.js'
import { useChatContext } from '../../composables/chat/use-chat-context.js'
import { useChatSessionContext } from '../../contexts/chat-session.js'
import { usePanesContext } from '../../contexts/panes.js'

const { t, n } = useI18n()

const chat = useChatSessionContext()
const { panel } = usePanesContext()
const {
  chat: activeChat,
  draft: activeDraft,
  streaming: chatStreaming,
  compacting: chatCompacting,
} = chat

const { limit, estimated, used, percent, breakdown, output, cachePercent, cost, loadCatalogCosts } =
  useChatContext(
    () => activeChat.value?.session,
    () => chatCatalog.value.models,
  )

/** A necessary condition only; whether the cut is worth it is decided by the main process. */
const canOfferCompact = computed(() => {
  const session = activeChat.value?.session
  const point = session?.compaction
  const prompts = (session?.messages ?? []).filter(
    (message) => message.role === 'user' && (!point || message.seq > point.compactedSeq),
  )

  return prompts.length > 2
})

// Reads as used, so it matches the provider and drops again after a compaction.
const contextText = computed(() => {
  const values = {
    used: n(used.value, 'tokens'),
    limit: n(limit.value, 'tokens'),
    percent: percent.value.toFixed(1),
  }

  // No measured reply yet: 0 would read as an empty window
  if (!used.value) {
    return t('chat.contextUsageUnknown', values)
  }

  return estimated.value ? t('chat.contextUsageEstimated', values) : t('chat.contextUsage', values)
})

// Keyed on percent used, like the arc: neutral until the window fills, red before it is full
const contextGaugeColors = {
  0: 'var(--color-gray-1000)',
  70: 'var(--color-amber-600)',
  80: 'var(--color-red-600)',
  90: 'var(--color-red-900)',
}

const data = computed(() =>
  [
    { name: t('chat.context.systemPrompt'), tokens: breakdown.value.systemPrompt },
    { name: t('chat.context.skills'), tokens: breakdown.value.skills },
    { name: t('chat.context.tools'), tokens: breakdown.value.tools },
    { name: t('chat.context.messages'), tokens: breakdown.value.messages },
    { name: t('chat.context.output'), tokens: output.value },
  ].filter((segment) => segment.tokens > 0),
)

const cacheHitRate = computed(() => cachePercent.value?.toFixed(1))

const compaction = shallowRef<Promise<ChatCompactionOutcome | 'failed' | null>>()
const compactionHint = shallowRef('')

let hideTimer: ReturnType<typeof setTimeout> | undefined
let promiseToken = 0

/** `null` means it never ran: the action was disabled. */
const hintOf = (outcome: ChatCompactionOutcome | 'failed' | null) => {
  switch (outcome) {
    case 'compacted':
      return t('chat.context.compacted')
    case 'nothing-to-cut':
      return t('chat.context.compactNoCut')
    case 'not-worth-cutting':
      return t('chat.context.compactNotWorth')
    case 'cancelled':
      return t('chat.context.compactCancelled')
    case 'failed':
      return t('chat.context.compactFailed')
    default:
      return ''
  }
}

const busy = computed(() => activeDraft.value || chatStreaming.value || chatCompacting.value)

const canReview = computed(() => (activeChat.value?.session.messages.length ?? 0) > 0)

// Opening the page beside the popover would leave the popover hanging over it
const usagePopover = shallowRef<InstanceType<typeof PPopover>>()

const openDetails = () => {
  const current = activeChat.value?.session

  if (!current) {
    return
  }

  panel.open({ kind: 'context', sessionId: current.id, title: current.title })
  void usagePopover.value?.hide()
}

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
    ref="usagePopover"
    trigger="click"
    position="top-end"
    content-class="p-2 bg-background-100 shadow-border-menu rounded-xl text-xs w-56"
    @show="loadCatalogCosts"
  >
    <PButton variant="ghost" icon-only>
      <PGauge :model-value="percent" size="xs" :colors="contextGaugeColors" />
    </PButton>

    <template v-if="limit" #content>
      <div class="text-xs">{{ contextText }}</div>

      <div v-if="cacheHitRate" class="text-xs mbs-1 text-foreground-secondary">
        {{ t('chat.cacheHitRate', { percent: cacheHitRate }) }}
      </div>

      <div v-if="cost > 0" class="text-xs mbs-1 text-foreground-secondary">
        {{ t('chat.estimatedCost', { cost: n(cost, 'cost') }) }}
      </div>

      <div v-if="estimated" class="text-xs my-1 text-foreground-secondary">
        {{ t('chat.context.estimated') }}
      </div>

      <PContextUsage v-if="data.length" class="min-w-40 mbs-1" :data="data" :total="limit" />

      <div v-if="canOfferCompact || canReview" class="border-t mbs-2 pbs-2 px-2 -mx-2">
        <div v-if="compactionHint" class="text-xs mbe-1 text-foreground-secondary">
          {{ compactionHint }}
        </div>

        <div class="flex items-center justify-end gap-1">
          <PButton
            v-if="canOfferCompact"
            size="xs"
            class="flex-1"
            :disabled="busy"
            @click="compactContext"
          >
            {{ t('chat.context.compact') }}
          </PButton>

          <PButton
            v-if="canReview"
            icon-only
            size="xs"
            :full-width="!canOfferCompact"
            :title="t('chat.context.details')"
            :aria-label="t('chat.context.details')"
            @click="openDetails"
          >
            <ITablerChartPie />
          </PButton>
        </div>
      </div>
    </template>
  </PPopover>
</template>
