<script setup lang="ts">
import { useHotkey } from '@tanstack/vue-hotkeys'
import { computed, onMounted, shallowRef } from 'vue'
import ITablerChevronDown from '~icons/tabler/chevron-down'
import ITablerChevronUp from '~icons/tabler/chevron-up'
import ITablerLetterCase from '~icons/tabler/letter-case'
import ITablerLoader2 from '~icons/tabler/loader-2'
import ITablerSearch from '~icons/tabler/search'
import ITablerX from '~icons/tabler/x'

const query = defineModel<string>('query', { required: true })
const caseSensitive = defineModel<boolean>('caseSensitive', { required: true })

const props = defineProps<{
  open: boolean
  matchCount: number
  activeIndex: number
  hasEarlier: boolean
  searchingEarlier: boolean
}>()

const emit = defineEmits<{
  next: []
  prev: []
  close: []
}>()

const { t } = useI18n()

const inputRef = shallowRef<{ focus: () => void; select: () => void }>()

const canNavigate = computed(
  () => query.value.length > 0 && (props.matchCount > 0 || props.hasEarlier),
)

const noMatches = computed(
  () =>
    query.value.length > 0 &&
    props.matchCount === 0 &&
    !props.searchingEarlier &&
    !props.hasEarlier,
)

const currentMatch = computed(() => (props.matchCount > 0 ? props.activeIndex + 1 : 0))

const onInputKeydown = (event: KeyboardEvent) => {
  if (event.isComposing || event.key !== 'Enter') {
    return
  }

  event.preventDefault()

  if (event.shiftKey) {
    emit('prev')
  } else {
    emit('next')
  }
}

const onEscape = (event: KeyboardEvent) => {
  if (event.isComposing) {
    return
  }

  event.preventDefault()
  event.stopPropagation()
  emit('close')
}

const focusInput = () => {
  inputRef.value?.focus()
  inputRef.value?.select()
}

onMounted(focusInput)

useHotkey('F3', () => emit('next'), {
  enabled: () => props.open,
  ignoreDefaultPrevented: true,
})

useHotkey('Shift+F3', () => emit('prev'), {
  enabled: () => props.open,
  ignoreDefaultPrevented: true,
})

defineExpose({ focusInput })
</script>

<template>
  <div
    v-if="open"
    data-press-ok
    role="search"
    class="chat-find-bar absolute top-2 end-4 z-10 flex items-center gap-1 rounded-lg border bg-background-100/95 p-1 shadow-md backdrop-blur-sm"
    @keydown.escape="onEscape"
  >
    <PInput
      ref="inputRef"
      v-model="query"
      size="xs"
      class="w-44 sm:w-56"
      :default-prefix-style="false"
      :default-suffix-style="false"
      :placeholder="t('chat.find.placeholder')"
      :input-attrs="{ 'aria-label': t('chat.find.placeholder') }"
      @keydown="onInputKeydown"
    >
      <template #prefix>
        <ITablerLoader2
          v-if="searchingEarlier"
          class="ms-2.5 size-3.5 shrink-0 text-foreground-secondary animate-spin motion-reduced:animate-none!"
          aria-hidden="true"
        />
        <ITablerSearch
          v-else
          class="ms-2.5 size-3.5 shrink-0 text-foreground-secondary"
          aria-hidden="true"
        />
      </template>

      <template #suffix>
        <span
          v-if="query.length > 0"
          class="px-1.5 text-xs tabular-nums select-none whitespace-nowrap"
          :class="noMatches ? 'text-red-900' : 'text-foreground-secondary'"
        >
          {{ t('chat.find.count', { current: currentMatch, total: matchCount }) }}
        </span>
      </template>
    </PInput>

    <PToggleButton
      :model-value="caseSensitive"
      size="xs"
      variant="ghost"
      icon-only
      :title="t('chat.find.matchCase')"
      :aria-label="t('chat.find.matchCase')"
      @update:model-value="caseSensitive = Boolean($event)"
    >
      <ITablerLetterCase class="size-4" aria-hidden="true" />
    </PToggleButton>

    <div class="h-4 border-s mx-0.5" aria-hidden="true" />

    <PButton
      size="xs"
      variant="ghost"
      icon-only
      :disabled="!canNavigate"
      :title="t('chat.find.previousShortcut')"
      :aria-label="t('chat.find.previous')"
      @click="emit('prev')"
    >
      <ITablerChevronUp class="size-4" aria-hidden="true" />
    </PButton>

    <PButton
      size="xs"
      variant="ghost"
      icon-only
      :disabled="!canNavigate"
      :title="t('chat.find.nextShortcut')"
      :aria-label="t('chat.find.next')"
      @click="emit('next')"
    >
      <ITablerChevronDown class="size-4" aria-hidden="true" />
    </PButton>

    <PButton
      size="xs"
      variant="ghost"
      icon-only
      :title="t('chat.find.closeShortcut')"
      :aria-label="t('chat.find.close')"
      @click="emit('close')"
    >
      <ITablerX class="size-4" aria-hidden="true" />
    </PButton>
  </div>
</template>
