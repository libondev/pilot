<script setup lang="ts">
import type { RemoteDirectoryListing } from '../../../shared/workspace/connections.js'
import { computed } from 'vue'
import ITablerArrowUp from '~icons/tabler/arrow-up'
import ITablerFolder from '~icons/tabler/folder'

const props = defineProps<{
  id: string
  modelValue: string
  listing: RemoteDirectoryListing | null
  loading: boolean
  errorText: string
  disabled?: boolean
}>()

const emit = defineEmits<{
  'update:modelValue': [value: string]
  commit: []
  navigate: [path: string]
}>()

const { t } = useI18n()

const parentOf = (path: string): string | null => {
  if (path === '/') {
    return null
  }

  const normalized = path.replace(/\/+$/, '')
  const index = normalized.lastIndexOf('/')

  return index <= 0 ? '/' : normalized.slice(0, index)
}

const parentPath = computed(() => (props.listing ? parentOf(props.listing.path) : null))

const childPath = (parent: string, name: string) =>
  parent === '/' ? `/${name}` : `${parent}/${name}`
</script>

<template>
  <div class="flex flex-col gap-1">
    <PLabel :for="id">{{ t('chat.wsl.path') }}</PLabel>

    <PInput
      :id="id"
      :aria-label="t('chat.wsl.path')"
      :model-value="modelValue"
      :invalid="Boolean(errorText)"
      :disabled="disabled"
      clearable
      :placeholder="t('chat.wsl.pathPlaceholder')"
      @update:model-value="emit('update:modelValue', $event)"
      @keydown.enter="emit('commit')"
    />

    <PAlert v-if="errorText" variant="error" size="sm">{{ errorText }}</PAlert>
  </div>

  <div class="h-52 overflow-y-auto rounded-lg border bg-background-100">
    <div v-if="loading" class="flex h-full items-center justify-center">
      <PSpinner />
    </div>

    <div v-else-if="listing" class="flex flex-col p-1">
      <button
        v-if="parentPath"
        type="button"
        class="flex items-center gap-2 rounded px-2 py-1 text-start text-xs text-foreground-secondary hover:bg-gray-alpha-200"
        :title="t('chat.wsl.parent')"
        :aria-label="t('chat.wsl.parent')"
        @click="emit('navigate', parentPath)"
      >
        <ITablerArrowUp class="size-3.5 shrink-0" />
        <span>..</span>
      </button>

      <button
        v-for="name in listing.entries"
        :key="name"
        type="button"
        class="flex items-center gap-2 rounded px-2 py-1 text-start hover:bg-gray-alpha-200"
        :title="name"
        @click="emit('navigate', childPath(listing.path, name))"
      >
        <ITablerFolder class="size-3.5 shrink-0 text-foreground-secondary" />
        <span class="min-w-0 truncate text-xs">{{ name }}</span>
      </button>
    </div>
  </div>
</template>
