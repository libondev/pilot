<script setup lang="ts">
import type { ChatSource } from '../../../shared/chat/chat.js'
import { computed, shallowRef } from 'vue'

const props = defineProps<{
  sources: readonly ChatSource[]
  /** Grid cells per row; the last cell becomes the "more" card when sources overflow. */
  limit?: number
}>()

const { t } = useI18n()

const expanded = shallowRef(false)

const limit = computed(() => Math.max(2, props.limit ?? 4))

const capped = computed(() => props.sources.length > limit.value)

const shown = computed(() =>
  expanded.value || !capped.value ? props.sources : props.sources.slice(0, limit.value - 1),
)

const hidden = computed(() => props.sources.length - shown.value.length)

const hostOf = (url: string) => {
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return ''
  }
}

const cardClass =
  'flex cursor-pointer min-w-0 flex-col gap-1 overflow-hidden rounded-lg border bg-background-100 p-2 text-start whitespace-normal break-normal self-focus-ring hover:bg-background-200'

const hiddenHosts = computed(() => {
  const seen = new Set<string>()
  const hosts: string[] = []

  for (const source of props.sources.slice(shown.value.length)) {
    const host = hostOf(source.url)

    if (host && !seen.has(host)) {
      seen.add(host)
      hosts.push(host)
    }
  }

  return hosts
})

const previewInitials = computed(() =>
  hiddenHosts.value.slice(0, 3).map((host) => ({ host, initial: host.slice(0, 1).toUpperCase() })),
)

const previewLabel = computed(() => {
  const hosts = hiddenHosts.value

  return hosts.length > 2 ? `${hosts.slice(0, 2).join(', ')}…` : hosts.join(', ')
})
</script>

<template>
  <div class="flex @container flex-col gap-1.5 w-full min-w-0 mbs-1">
    <div class="flex items-center gap-1.5 text-xs text-foreground-secondary">
      <span>{{ t('chat.sources.title') }}</span>
      <span class="font-normal tabular-nums">{{ sources.length }}</span>
    </div>

    <div class="grid grid-cols-1 gap-1.5 @sm:grid-cols-2 @xl:grid-cols-4">
      <a
        v-for="(source, index) in shown"
        :key="source.url"
        :href="source.url"
        target="_blank"
        rel="noreferrer"
        :class="cardClass"
      >
        <span class="flex min-w-0 items-center gap-2 text-xs text-foreground-secondary">
          <span class="truncate">{{ hostOf(source.url) }}</span>
          <span
            class="ms-auto inline-flex size-4 shrink-0 items-center justify-center rounded-full bg-gray-alpha-100 text-[10px] leading-none tabular-nums"
          >
            {{ index + 1 }}
          </span>
        </span>

        <span class="line-clamp-2 break-words text-sm font-medium text-foreground">
          {{ source.title }}
        </span>
      </a>

      <button v-if="hidden > 0" type="button" :class="cardClass" @click="expanded = true">
        <span class="flex min-w-0 items-center gap-2 text-xs text-foreground-secondary">
          <span v-if="previewInitials.length" class="flex items-center -space-x-1">
            <span
              v-for="entry in previewInitials"
              :key="entry.host"
              class="inline-flex size-4 items-center justify-center rounded-full border border-background-100 bg-gray-alpha-100 text-[9px] leading-none"
            >
              {{ entry.initial }}
            </span>
          </span>
        </span>

        <span class="text-sm font-medium text-foreground">
          {{ t('chat.sources.more', { count: hidden }) }}
        </span>

        <span v-if="previewLabel" class="truncate text-xs text-foreground-secondary">
          {{ previewLabel }}
        </span>
      </button>

      <button v-if="expanded" type="button" :class="cardClass" @click="expanded = false">
        <span class="flex min-w-0 items-center gap-2 text-sm font-medium text-foreground">
          <ITablerChevronUp class="size-4 shrink-0" />
          <span class="truncate">{{ t('chat.sources.less') }}</span>
        </span>
      </button>
    </div>
  </div>
</template>
