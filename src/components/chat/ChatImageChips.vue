<script setup lang="ts">
import PImagePreview from 'pxd/components/image-preview'
import { computed, ref } from 'vue'
import ITablerPhoto from '~icons/tabler/photo'
import { imageLoader } from '../../composables/chat/images.js'

/**
 * The pictures of one message — a prompt's or a tool's — as chips: the file name is the content, and
 * the picture itself is one click away in the viewer, which reads the bytes by id the first time it
 * shows one.
 */
const props = defineProps<{
  messageId: string
  parts: readonly { id: string; mimeType: string; name?: string }[]
}>()

const { t } = useI18n()

const preview = ref<InstanceType<typeof PImagePreview>>()

const items = computed(() =>
  props.parts.map((part, index) => ({
    src: imageLoader(props.messageId, part),
    alt: part.name ?? t('chat.imageAlt', { index: index + 1 }),
  })),
)

const labelOf = (index: number) =>
  props.parts[index]?.name ?? t('chat.imageAlt', { index: index + 1 })

const open = (index: number) => preview.value?.open(index)
</script>

<template>
  <div class="flex flex-wrap gap-1.5">
    <button
      v-for="(part, index) in parts"
      :key="part.id"
      type="button"
      class="inline-flex max-w-56 cursor-zoom-in items-center gap-1 rounded-md border bg-background-100 px-2 py-0.5 text-xs text-foreground hover:bg-background-200"
      @click="open(index)"
    >
      <ITablerPhoto class="size-3.5 shrink-0 text-foreground-secondary" />
      <span class="truncate">{{ labelOf(index) }}</span>
    </button>

    <PImagePreview ref="preview" variant="viewer" :data="items">
      <template #error>
        <span class="flex size-full items-center justify-center text-sm text-white/70">
          {{ t('chat.imageUnavailable') }}
        </span>
      </template>
    </PImagePreview>
  </div>
</template>
