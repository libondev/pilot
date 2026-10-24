<script setup lang="ts">
import type { ChatUsage } from '../../../shared/chat/chat.js'
import { useI18n } from 'vue-i18n'

defineProps<{ usage: ChatUsage }>()

const { n } = useI18n()
</script>

<template>
  <div class="flex min-w-40 flex-col gap-1 text-xs">
    <template v-if="usage.context">
      <!-- The split of the prompt is estimated for its fixed parts and measured for the rest -->
      <div class="flex justify-between gap-6">
        <span class="opacity-70">{{ $t('chat.context.systemPrompt') }}</span>
        <span>≈ {{ n(usage.context.systemPrompt, 'tokens') }}</span>
      </div>
      <div class="flex justify-between gap-6">
        <span class="opacity-70">{{ $t('chat.context.tools') }}</span>
        <span>≈ {{ n(usage.context.tools, 'tokens') }}</span>
      </div>
      <div class="flex justify-between gap-6">
        <span class="opacity-70">{{ $t('chat.context.messages') }}</span>
        <span>{{ n(usage.context.messages, 'tokens') }}</span>
      </div>
    </template>
    <div class="flex justify-between gap-6">
      <span class="opacity-70">{{ $t('chat.context.output') }}</span>
      <span>{{ n(usage.output, 'tokens') }}</span>
    </div>
    <div class="flex justify-between gap-6 border-t pt-1">
      <span>{{ $t('chat.context.total') }}</span>
      <span>{{ n(usage.totalTokens, 'tokens') }}</span>
    </div>
  </div>
</template>
