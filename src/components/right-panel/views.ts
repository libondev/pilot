import type { PanelKind } from '../../composables/layout/use-right-panel.js'
import type { Component } from 'vue'
import { defineAsyncComponent } from 'vue'

// One entry per kind; the rest of the panel knows only this map.
export const panelViews = {
  file: defineAsyncComponent(() => import('./FilePreviewView.vue')),
  changes: defineAsyncComponent(() => import('./ChangesView.vue')),
  browser: defineAsyncComponent(() => import('./BrowserPanelView.vue')),
  'turn-diff': defineAsyncComponent(() => import('./TurnDiffView.vue')),
  context: defineAsyncComponent(() => import('./ContextView.vue')),
} satisfies Record<PanelKind, Component>
