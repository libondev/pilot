import type { RouteRecordRaw } from 'vue-router'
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
  // vue-router replaces every record with the raw generated routes on a page edit, and the layout
  // wrappers setupLayouts() built at startup are not part of that module, so rebuilding them here
  // keeps the layout (and its sidebar) mounted across HMR instead of dropping it with the records.
  handleHotUpdate(router, (nextRoutes: RouteRecordRaw[]) => {
    router.clearRoutes()

    for (const route of setupLayouts(nextRoutes)) {
      router.addRoute(route)
    }
  })
}
