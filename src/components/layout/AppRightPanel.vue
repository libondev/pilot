<script setup lang="ts">
import type { BrowserPanelState } from '../../../shared/ipc/ipc-api.js'
import type { PanelTab } from '../../composables/layout/use-right-panel.js'
import { usePanesContext } from '../../contexts/panes.js'
import { electronApi } from '../../ipc/electron-api.js'
import BrowserPanelView from '../right-panel/BrowserPanelView.vue'
import { panelIcons, panelViews } from '../right-panel/views.js'

const { panel, right } = usePanesContext()
const { tabs, activeId, activate, close, ensure, setTitle, openStart } = panel

const { t } = useI18n()

const nonBrowserTabs = computed(() =>
  tabs.value.filter(
    (tab): tab is PanelTab & { kind: Exclude<PanelTab['kind'], 'browser'> } =>
      tab.kind !== 'browser',
  ),
)
const activeTab = computed(() => tabs.value.find((tab) => tab.id === activeId.value))
const browserActive = computed(() => activeTab.value?.kind === 'browser')
const browserVisible = computed(() => browserActive.value && !right.collapsed.value)
const browserTabId = computed(() => {
  const target = activeTab.value?.target

  return target?.kind === 'browser' ? target.tab : ''
})

// A file or a patch is named by its path; the changes list and the browser name themselves
const titleOf = (tab: PanelTab) => tab.title || t(`rightPanel.view.${tab.kind}`)
const pathOf = (tab: PanelTab) => {
  if (tab.target.kind === 'file') {
    return tab.target.internal ? '' : tab.target.path
  }

  return tab.target.kind === 'turn-diff' ? tab.target.path : ''
}

const closeTab = (tab: PanelTab) => {
  close(tab.id)

  if (tab.target.kind === 'browser') {
    void electronApi?.browser?.close(tab.target.tab)
  }
}

// The main process owns browser tabs; the strip mirrors the ones marked listed
const syncBrowserTabs = (state: BrowserPanelState) => {
  const listed = new Map(
    state.tabs.filter((entry) => entry.listed).map((entry) => [entry.tab, entry]),
  )

  for (const tab of tabs.value) {
    if (tab.target.kind === 'browser' && !listed.has(tab.target.tab)) {
      close(tab.id)
    }
  }

  for (const [id, entry] of listed) {
    const panelTab = ensure({ kind: 'browser', tab: id })

    setTitle(panelTab.id, entry.title || entry.url)
  }
}

const browser = electronApi?.browser
let stopReveal: (() => void) | undefined
let stopState: (() => void) | undefined

onMounted(async () => {
  stopReveal = browser?.onReveal((tab) => {
    panel.open({ kind: 'browser', tab })
  })
  stopState = browser?.onState(syncBrowserTabs)

  if (browser) {
    syncBrowserTabs(await browser.current())
  }
})

onBeforeUnmount(() => {
  stopReveal?.()
  stopState?.()
})
</script>

<template>
  <aside class="size-full flex flex-col bg-background-100">
    <div class="h-9 shrink-0 flex items-center gap-1 border-b p-1 bg-background-200">
      <PButton
        icon-only
        size="xs"
        variant="ghost"
        :aria-label="$t('rightPanel.openStart')"
        :title="$t('rightPanel.openStart')"
        @click="openStart()"
      >
        <ITablerPlus />
      </PButton>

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
            @click.middle.prevent="closeTab(tab)"
          >
            <component
              :is="panelIcons[tab.kind]"
              v-if="panelIcons[tab.kind]"
              class="size-3 shrink-0 text-foreground-secondary"
            />
            <span class="min-w-0 truncate">{{ titleOf(tab) }}</span>
            <span
              class="cursor-pointer p-1 rounded-sm -me-1 outline-none self-focus-ring hover:bg-background-hover active:bg-background-active motion-safe:transition-colors"
              :aria-label="$t('rightPanel.closeTab')"
              :title="$t('rightPanel.closeTab')"
              tabindex="0"
              @click.stop="closeTab(tab)"
            >
              <ITablerX />
            </span>
          </button>
        </div>
      </div>
    </div>

    <div v-show="tabs.length && !browserActive" class="min-h-0 flex-1">
      <component
        v-for="tab in nonBrowserTabs"
        :is="panelViews[tab.kind]"
        v-show="tab.id === activeId"
        :key="tab.id"
        :target="tab.target"
        class="size-full"
      />
    </div>

    <!-- Kept mounted across tab switches and panel collapses so <webview> guests stay alive for background agent tabs. -->
    <BrowserPanelView :active="browserActive" :visible="browserVisible" :tab="browserTabId" />
  </aside>
</template>
