<script setup lang="ts">
import type { ChatUsage } from '../../../shared/chat/chat.js'
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'

const props = defineProps<{
  usage: ChatUsage
  total?: number
}>()

const { t } = useI18n()

const data = computed(() => {
  const context = props.usage.context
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
</script>

<template>
  <PContextUsage :total="total ?? usage.totalTokens" :data="data" size="sm" class="min-w-40" />
</template>
