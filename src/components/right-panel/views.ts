import type { PanelKind } from '../../composables/layout/use-right-panel.js'
import type { Component } from 'vue'
import { defineAsyncComponent } from 'vue'

// One entry per kind: everything else in the panel is written against this map, not against a view.
export const panelViews = {
  file: defineAsyncComponent(() => import('./FilePreviewView.vue')),
  diff: defineAsyncComponent(() => import('./DiffView.vue')),
  changes: defineAsyncComponent(() => import('./ChangesView.vue')),
} satisfies Record<PanelKind, Component>
