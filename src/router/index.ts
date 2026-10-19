import { useViewTransition } from 'pxd/composables'
import { setupLayouts } from 'virtual:generated-layouts'
import { createRouter, createWebHashHistory } from 'vue-router'
import { handleHotUpdate, routes } from 'vue-router/auto-routes'
import { effectiveReduceMotion } from '../composables/use-app-settings.js'

export const router = createRouter({
  history: createWebHashHistory(),
  routes: setupLayouts(routes),
})

useViewTransition(router, {
  shouldTransition: () => !effectiveReduceMotion.value,
})

if (import.meta.hot) {
  handleHotUpdate(router)
}
