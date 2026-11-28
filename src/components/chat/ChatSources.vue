<script setup lang="ts">
import type { ChatSource } from '../../../shared/chat/chat.js'

defineProps<{ sources: readonly ChatSource[] }>()

const { t, d } = useI18n()

const hostOf = (url: string) => {
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return ''
  }
}

/** A search engine may publish a date the reader can parse, and sometimes only words. */
const dateOf = (value: string) => {
  const at = new Date(value)

  return Number.isNaN(at.getTime()) ? value : d(at, 'sourceDate')
}

const metaOf = (source: ChatSource) =>
  [hostOf(source.url), source.publishedAt && dateOf(source.publishedAt)].filter(Boolean).join(' · ')
</script>

<template>
  <div class="flex flex-col gap-1 w-full min-w-0 max-w-2xl mbs-1">
    <div class="text-xs font-medium text-foreground-secondary">{{ t('chat.sources.title') }}</div>
    <a
      v-for="(source, index) in sources"
      :key="source.url"
      :href="source.url"
      target="_blank"
      rel="noreferrer"
      class="flex w-full min-w-0 items-start gap-2 overflow-hidden rounded-lg border bg-background-100 p-2 whitespace-normal break-normal self-focus-ring hover:bg-background-200"
    >
      <span
        class="mt-0.5 inline-flex size-4 shrink-0 items-center justify-center rounded-full bg-gray-alpha-100 text-[10px] leading-none text-foreground-secondary"
      >
        {{ index + 1 }}
      </span>
      <span class="flex min-w-0 flex-1 flex-col gap-0.5">
        <span class="truncate text-sm font-medium text-foreground">{{ source.title }}</span>
        <span v-if="metaOf(source)" class="truncate text-xs text-foreground-secondary">
          {{ metaOf(source) }}
        </span>
        <span
          v-if="source.snippet"
          class="line-clamp-2 break-words text-xs text-foreground-secondary"
        >
          {{ source.snippet }}
        </span>
      </span>
    </a>
  </div>
</template>
