<script setup lang="ts">
import PPopover from 'pxd/components/popover'
import { computed, shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { chatCatalog } from '../../composables/chat/catalog.js'
import { useChatContext } from '../../composables/chat/use-chat-context.js'
import { useSubagentUsage } from '../../composables/chat/use-subagent-usage.js'
import { appSettings } from '../../composables/use-app-settings.js'
import { useChatSessionContext } from '../../contexts/chat-session.js'
import { usePanesContext } from '../../contexts/panes.js'

const { t, n } = useI18n()

const { chat: activeChat } = useChatSessionContext()
const { panel } = usePanesContext()

const popoverOpen = shallowRef(false)

const { rows: subagentRows } = useSubagentUsage(
  () => activeChat.value?.session.id,
  () => popoverOpen.value,
)

const {
  limit,
  compactAtPercent,
  estimated,
  used,
  percent,
  breakdown,
  output,
  cachePercentText,
  cost,
  subagentCost,
  loadCatalogCosts,
} = useChatContext(
  () => activeChat.value?.session,
  () => chatCatalog.value.models,
  () => appSettings.value.chatCompaction,
  subagentRows,
)

watch(subagentRows, () => {
  if (subagentRows.value.length) {
    void loadCatalogCosts()
  }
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

// Neutral until the window fills, amber on the approach, red at the line where a run compacts
const contextGaugeColors = computed(() => {
  const trigger = compactAtPercent.value
  const colors: Record<string, string> = { '0': 'var(--color-gray-1000)' }

  if (trigger > 0) {
    colors[String(Math.floor(trigger * 0.8))] = 'var(--color-amber-600)'
    colors[String(Math.floor(trigger))] = 'var(--color-red-600)'
    colors['95'] = 'var(--color-red-900)'
  }

  return colors
})

const data = computed(() =>
  [
    { name: t('chat.context.systemPrompt'), tokens: breakdown.value.systemPrompt },
    { name: t('chat.context.skills'), tokens: breakdown.value.skills },
    { name: t('chat.context.tools'), tokens: breakdown.value.tools },
    { name: t('chat.context.messages'), tokens: breakdown.value.messages },
    { name: t('chat.context.output'), tokens: output.value },
  ].filter((segment) => segment.tokens > 0),
)

const canReview = computed(() => (activeChat.value?.session.history.entries.length ?? 0) > 0)

// Opening the page beside the popover would leave the popover hanging over it
const usagePopover = shallowRef<InstanceType<typeof PPopover>>()

const onPopoverShow = () => {
  popoverOpen.value = true
  void loadCatalogCosts()
}

const openDetails = () => {
  const current = activeChat.value?.session

  if (!current) {
    return
  }

  panel.open({ kind: 'context', sessionId: current.id, title: current.title })
  void usagePopover.value?.hide()
}
</script>

<template>
  <PPopover
    ref="usagePopover"
    trigger="click"
    position="top-end"
    content-class="p-2 bg-background-100 shadow-border-menu rounded-xl text-xs w-56 cursor-default"
    @show="onPopoverShow"
    @hide="popoverOpen = false"
  >
    <PButton variant="ghost" icon-only data-press-ok :aria-label="contextText" :title="contextText">
      <PGauge :model-value="percent" size="xs" :colors="contextGaugeColors" />
    </PButton>

    <template v-if="limit" #content>
      <div>{{ contextText }}</div>

      <div v-if="cachePercentText" class="text-foreground-secondary">
        {{ t('chat.cacheHitRate', { percent: cachePercentText }) }}
      </div>

      <div v-if="cost > 0" class="text-foreground-secondary">
        {{ t('chat.estimatedCost', { cost: n(cost, 'cost') }) }}
      </div>

      <div v-if="subagentCost > 0" class="text-foreground-secondary">
        {{ t('chat.subagentCost', { cost: n(subagentCost, 'cost') }) }}
      </div>

      <div v-if="estimated" class="my-1 text-foreground-secondary">
        {{ t('chat.context.estimated') }}
      </div>

      <PContextUsage v-if="data.length" class="min-w-40 mbs-1.5" :data="data" :total="limit" />

      <div v-if="canReview" class="border-t mbs-2 pbs-2 px-2 -mx-2">
        <PButton size="xs" full-width data-press-ok @click="openDetails">
          {{ t('chat.context.details') }}
        </PButton>
      </div>
    </template>
  </PPopover>
</template>
