import type { PanelKind } from '../../composables/layout/use-right-panel.js'
import type { Component } from 'vue'
import { defineAsyncComponent } from 'vue'

// One entry per non-browser kind; BrowserPanelView stays permanently mounted for <webview> guests.
export const panelViews = {
  file: defineAsyncComponent(() => import('./FilePreviewView.vue')),
  changes: defineAsyncComponent(() => import('./ChangesView.vue')),
  'turn-diff': defineAsyncComponent(() => import('./TurnDiffView.vue')),
  context: defineAsyncComponent(() => import('./ContextView.vue')),
} satisfies Record<Exclude<PanelKind, 'browser'>, Component>
