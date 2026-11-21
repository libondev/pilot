<script setup lang="ts">
import type { ChatSource } from '../../../shared/chat/chat.js'

defineProps<{ sources: readonly ChatSource[] }>()

const { t } = useI18n()

const hostOf = (url: string) => {
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return ''
  }
}

const metaOf = (source: ChatSource) =>
  [hostOf(source.url), source.publishedAt].filter(Boolean).join(' · ')
</script>

<template>
  <div class="flex flex-col gap-1 w-full max-w-full mbs-1">
    <div class="text-xs font-medium text-foreground-secondary">{{ t('chat.sources.title') }}</div>
    <a
      v-for="(source, index) in sources"
      :key="source.url"
      :href="source.url"
      target="_blank"
      rel="noreferrer"
      class="group w-full flex min-w-0 gap-2 rounded-lg border bg-background-100 p-2 hover:bg-background-200"
    >
      <span
        class="mt-0.5 inline-flex size-4 shrink-0 items-center justify-center rounded-full bg-gray-alpha-100 text-[10px] leading-none text-foreground-secondary"
      >
        {{ index + 1 }}
      </span>
      <span class="flex min-w-0 flex-col gap-0.5">
        <span class="truncate text-sm font-medium text-foreground">{{ source.title }}</span>
        <span v-if="metaOf(source)" class="truncate text-xs text-foreground-secondary">
          {{ metaOf(source) }}
        </span>
        <span v-if="source.snippet" class="line-clamp-2 text-xs text-foreground-secondary">
          {{ source.snippet }}
        </span>
      </span>
    </a>
  </div>
</template>
