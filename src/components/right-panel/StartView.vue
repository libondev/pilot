<script setup lang="ts">
import type { PanelTarget } from '../../composables/layout/use-right-panel.js'
import { usePanesContext } from '../../contexts/panes.js'
import { electronApi } from '../../ipc/electron-api.js'

defineProps<{ target: PanelTarget }>()

const { t } = useI18n()
const { panel } = usePanesContext()

const openBrowser = async () => {
  const state = await electronApi?.browser?.open()

  if (state?.active) {
    panel.open({ kind: 'browser', tab: state.active })
  }
}
</script>

<template>
  <div class="size-full flex items-center justify-center">
    <div class="flex flex-col items-center gap-3 p-6 text-center">
      <ITablerFileSearch class="text-2xl text-foreground-secondary" />

      <PText variant="secondary" class="text-xs">{{ t('rightPanel.empty') }}</PText>

      <PButton size="xs" class="px-2" variant="ghost" @click="panel.openFromPicker()">
        <template #prefix>
          <ITablerFolderOpen />
        </template>
        {{ t('rightPanel.openFile') }}
      </PButton>

      <PButton size="xs" class="px-2" variant="ghost" @click="openBrowser()">
        <template #prefix>
          <ITablerWorld />
        </template>
        {{ t('rightPanel.openBrowser') }}
      </PButton>
    </div>
  </div>
</template>
