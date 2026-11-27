<script setup lang="ts">
import type { PanelTab } from '../../composables/layout/use-right-panel.js'
import { usePanesContext } from '../../contexts/panes.js'
import { electronApi } from '../../ipc/electron-api.js'
import { panelViews } from '../right-panel/views.js'

const { panel, toggleRight } = usePanesContext()
const { tabs, activeId, activate, close, openFromPicker } = panel

const { t } = useI18n()

// A file or a patch is named by its path; the changes list and the browser name themselves
const titleOf = (tab: PanelTab) => tab.title || t(`rightPanel.view.${tab.kind}`)
const pathOf = (tab: PanelTab) =>
  tab.target.kind === 'file' || tab.target.kind === 'turn-diff' ? tab.target.path : ''

// The agent asked to be seen: open the panel on its tab, or close it when it is done
const browser = electronApi?.browser
let stopReveal: (() => void) | undefined
let stopConceal: (() => void) | undefined

const openBrowser = () => {
  const open = tabs.value.find((entry) => entry.kind === 'browser')

  if (open) {
    activate(open.id)

    return
  }

  panel.open({ kind: 'browser', tab: '' })
}

onMounted(() => {
  stopReveal = browser?.onReveal((tab) => {
    panel.open({ kind: 'browser', tab })
  })

  stopConceal = browser?.onConceal(() => {
    const open = tabs.value.find((entry) => entry.kind === 'browser')

    if (open) {
      close(open.id)
    }
  })
})

onBeforeUnmount(() => {
  stopReveal?.()
  stopConceal?.()
})
</script>

<template>
  <aside class="size-full flex flex-col">
    <div class="h-9 shrink-0 flex items-center gap-1 border-b p-1 bg-background-200">
      <div
        v-if="tabs.length"
        class="min-w-0 flex-1 flex items-center gap-1 overflow-x-auto scrollbar-none"
      >
        <div
          v-for="tab in tabs"
          :key="tab.id"
          class="shrink-0 flex items-center rounded-md border select-none"
          :class="
            tab.id === activeId ? 'bg-background-100' : 'hover:bg-gray-100 border-transparent'
          "
        >
          <button
            type="button"
            role="tab"
            :aria-selected="tab.id === activeId"
            :title="pathOf(tab)"
            class="min-w-0 h-7 px-2 flex items-center font-medium outline-none self-focus-ring gap-1 text-xs truncate max-w-44 motion-safe:transition-colors"
            :class="tab.id === activeId ? 'text-foreground' : 'text-foreground-secondary'"
            @click="activate(tab.id)"
            @click.middle.prevent="close(tab.id)"
          >
            <ITablerGitCompare v-if="tab.kind === 'changes'" class="size-3 shrink-0" />
            <ITablerFileDiff v-else-if="tab.kind === 'turn-diff'" class="size-3 shrink-0" />
            <ITablerChartPie v-else-if="tab.kind === 'context'" class="size-3 shrink-0" />
            <span class="min-w-0 truncate">{{ titleOf(tab) }}</span>
            <span
              class="cursor-pointer p-1 rounded-sm -me-1 outline-none self-focus-ring hover:bg-background-hover active:bg-background-active motion-safe:transition-colors"
              :aria-label="$t('rightPanel.closeTab')"
              :title="$t('rightPanel.closeTab')"
              tabindex="0"
              @click.stop="close(tab.id)"
            >
              <ITablerX />
            </span>
          </button>
        </div>
      </div>

      <PButton
        icon-only
        size="xs"
        variant="ghost"
        class="ms-auto"
        :aria-label="$t('rightPanel.hide')"
        :title="$t('rightPanel.hide')"
        @click="toggleRight()"
      >
        <ITablerX />
      </PButton>
    </div>

    <div v-if="tabs.length" class="min-h-0 flex-1">
      <component
        v-for="tab in tabs"
        :is="panelViews[tab.kind]"
        v-show="tab.id === activeId"
        :key="tab.id"
        :target="tab.target"
        class="size-full"
      />
    </div>

    <div v-else class="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
      <ITablerFileSearch class="text-2xl text-foreground-secondary" />

      <PText variant="secondary" class="text-xs">{{ $t('rightPanel.empty') }}</PText>

      <PButton size="xs" class="px-2" variant="ghost" @click="openFromPicker()">
        <template #prefix>
          <ITablerFolderOpen />
        </template>
        {{ $t('rightPanel.openFile') }}
      </PButton>

      <PButton size="xs" class="px-2" variant="ghost" @click="openBrowser()">
        <template #prefix>
          <ITablerWorld />
        </template>
        {{ $t('rightPanel.openBrowser') }}
      </PButton>
    </div>
  </aside>
</template>
