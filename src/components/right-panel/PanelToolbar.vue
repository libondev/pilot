<script setup lang="ts">
import type { ConnectionId } from '../../../shared/workspace/connections.js'
import { isNil } from 'pxd/utils/is'
import { appSettings, setSetting } from '../../composables/use-app-settings.js'
import { electronApi } from '../../ipc/electron-api.js'

const props = withDefaults(
  defineProps<{
    title?: string
    revealPath?: string
    revealConnectionId?: ConnectionId
    // `undefined` hides the open button, `false` keeps it disabled (a deleted file has nothing to open).
    openable?: boolean
    busy?: boolean
    wrap?: boolean
    mentionable?: boolean
    mentionBusy?: boolean
  }>(),
  // An absent boolean prop is false in Vue, but both buttons read absence as "not offered".
  { openable: undefined, wrap: undefined },
)

defineEmits<{ open: []; refresh: []; mention: [] }>()

const { t } = useI18n()

const reveal = () => {
  if (props.revealPath) {
    void electronApi?.files.reveal(props.revealPath, props.revealConnectionId)
  }
}

// Stored, so the next preview opens the way the last one was left
const wrapped = computed({
  get: () => appSettings.value.wrapPreview,
  set: (value: boolean) => {
    void setSetting('wrapPreview', value)
  },
})
</script>

<template>
  <div class="shrink-0 flex items-center gap-1 border-b px-2 py-1 select-none">
    <span
      v-if="props.title"
      class="min-w-0 flex-1 truncate text-xs text-foreground-secondary"
      :title="props.title"
    >
      {{ props.title }}
    </span>

    <span v-else class="flex-1" />

    <slot name="actions" />

    <PButton
      v-if="!isNil(props.openable)"
      icon-only
      size="xxs"
      variant="ghost"
      :disabled="!props.openable"
      :title="t('rightPanel.openCurrent')"
      :aria-label="t('rightPanel.openCurrent')"
      @click="$emit('open')"
    >
      <ITablerFile />
    </PButton>

    <PCopyButton
      v-if="props.revealPath"
      size="xxs"
      variant="ghost"
      :title="t('rightPanel.copyPath')"
      :aria-label="t('rightPanel.copyPath')"
      :content="props.revealPath"
    />

    <PButton
      v-if="props.mentionable"
      icon-only
      size="xxs"
      variant="ghost"
      data-press-ok
      :disabled="props.mentionBusy"
      :title="t('rightPanel.addToChat')"
      :aria-label="t('rightPanel.addToChat')"
      @click="$emit('mention')"
    >
      <ITablerMessagePlus />
    </PButton>

    <PButton
      v-if="props.revealPath"
      icon-only
      size="xxs"
      variant="ghost"
      :title="t('rightPanel.reveal')"
      :aria-label="t('rightPanel.reveal')"
      @click="reveal"
    >
      <ITablerFolder />
    </PButton>

    <PToggleButton
      v-if="props.wrap !== false"
      v-model="wrapped"
      icon-only
      size="xxs"
      variant="ghost"
      data-press-ok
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
      <ITablerRefresh />
    </PButton>
  </div>
</template>
