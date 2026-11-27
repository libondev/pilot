<script setup lang="ts">
import { appSettings, setSetting } from '../../composables/use-app-settings.js'

const props = defineProps<{
  title?: string
  /**
   * `undefined` hides the open button, `false` keeps it disabled (a deleted file has nothing to open).
   */
  openable?: boolean
  busy?: boolean
  wrap?: boolean
}>()

defineEmits<{ open: []; refresh: [] }>()

const { t } = useI18n()

// Stored, so the next preview opens the way the last one was left
const wrapped = computed({
  get: () => appSettings.value.wrapPreview,
  set: (value: boolean) => {
    void setSetting('wrapPreview', value)
  },
})
</script>

<template>
  <div class="shrink-0 flex items-center gap-1 border-b px-2 py-1">
    <span class="min-w-0 flex-1 truncate text-xs text-foreground-secondary" :title="props.title">
      {{ props.title }}
    </span>

    <PButton
      v-if="props.openable !== undefined"
      icon-only
      size="xxs"
      variant="ghost"
      :disabled="!props.openable"
      :title="t('rightPanel.openCurrent')"
      :aria-label="t('rightPanel.openCurrent')"
      @click="$emit('open')"
    >
      <ITablerFile class="text-gray-900" />
    </PButton>

    <PToggleButton
      v-if="props.wrap !== false"
      v-model="wrapped"
      icon-only
      size="xxs"
      variant="ghost"
      :aria-pressed="wrapped"
      :aria-label="t('rightPanel.wrap')"
      :title="t('rightPanel.wrap')"
    >
      <ITablerTextWrap v-if="wrapped" />
      <ITablerTextWrapDisabled v-else />
    </PToggleButton>

    <PButton
      icon-only
      size="xxs"
      variant="ghost"
      data-press-ok
      :disabled="props.busy"
      :title="t('rightPanel.refresh')"
      :aria-label="t('rightPanel.refresh')"
      @click="$emit('refresh')"
    >
      <ITablerRefresh class="text-gray-900" />
    </PButton>
  </div>
</template>
