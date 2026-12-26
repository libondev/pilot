import type { PanelKind } from '../../composables/layout/use-right-panel.js'
import type { Component } from 'vue'
import { defineAsyncComponent } from 'vue'
import ITablerChartBar from '~icons/tabler/chart-bar'
import ITablerChartPie from '~icons/tabler/chart-pie'
import ITablerFileDiff from '~icons/tabler/file-diff'
import ITablerGitCompare from '~icons/tabler/git-compare'
import ITablerRobot from '~icons/tabler/robot'

// One entry per non-browser kind; BrowserPanelView stays permanently mounted for <webview> guests.
export const panelViews = {
  file: defineAsyncComponent(() => import('./FilePreviewView.vue')),
  changes: defineAsyncComponent(() => import('./ChangesView.vue')),
  'turn-diff': defineAsyncComponent(() => import('./TurnDiffView.vue')),
  context: defineAsyncComponent(() => import('./ContextView.vue')),
  subagents: defineAsyncComponent(() => import('./SubagentsView.vue')),
  usage: defineAsyncComponent(() => import('./UsageView.vue')),
  start: defineAsyncComponent(() => import('./StartView.vue')),
} satisfies Record<Exclude<PanelKind, 'browser'>, Component>

/** The icon a tab strip shows for its kind; `file` keeps no icon of its own. */
export const panelIcons: Record<PanelKind, Component | undefined> = {
  file: undefined,
  changes: ITablerGitCompare,
  'turn-diff': ITablerFileDiff,
  context: ITablerChartPie,
  subagents: ITablerRobot,
  usage: ITablerChartBar,
  start: undefined,
  browser: undefined,
}
