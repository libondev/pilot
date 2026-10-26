<script setup lang="ts">
import type { ChatUsage } from '../../../shared/chat/chat.js'
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'

const props = defineProps<{
  usage?: Readonly<ChatUsage>
  total?: number
  contextText?: string
  contextPercent?: number
}>()

const { t } = useI18n()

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

  const prompt = context
    ? [
        { name: t('chat.context.systemPrompt'), tokens: context.systemPrompt },
        { name: t('chat.context.tools'), tokens: context.tools },
        { name: t('chat.context.messages'), tokens: context.messages },
      ]
    : [
        {
          name: t('chat.context.prompt'),
          tokens: props.usage.input + props.usage.cacheRead + props.usage.cacheWrite,
        },
      ]

  // Zero-token segments only add noise to the legend.
  return [...prompt, { name: t('chat.context.output'), tokens: props.usage.output }].filter(
    (segment) => segment.tokens > 0,
  )
})

const cacheHitRate = computed(() => {
  const usage = props.usage

  if (!usage) {
    return undefined
  }

  const prompt = usage.input + usage.cacheRead + usage.cacheWrite

  return prompt > 0 ? ((usage.cacheRead / prompt) * 100).toFixed(1) : undefined
})
</script>

<template>
  <PPopover
    position="top"
    content-class="p-2 bg-background-100 shadow-border-menu rounded-xl text-xs"
  >
    <PButton variant="ghost" icon>
      <PGauge :model-value="contextPercent" size="xs" :colors="contextGaugeColors" />
    </PButton>

    <template v-if="total" #content>
      <div class="text-xs">{{ contextText }}</div>
      <div v-if="cacheHitRate" class="text-xs mbs-0.5 text-foreground-secondary">
        {{ t('chat.cacheHitRate', { percent: cacheHitRate }) }}
      </div>

      <PContextUsage
        size="sm"
        class="min-w-40 mbs-1"
        :data="data"
        :total="total ?? usage?.totalTokens"
      />
    </template>
  </PPopover>
</template>
