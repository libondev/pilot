import type { RouteRecordRaw } from 'vue-router'
import { useViewTransition } from 'pxd/composables'
import { setupLayouts } from 'virtual:generated-layouts'
import { createRouter, createWebHashHistory } from 'vue-router'
import { handleHotUpdate, routes } from 'vue-router/auto-routes'
import { defaultChatContainerId } from '../../shared/chat/chat.js'
import { draftIdFor } from '../composables/chat/drafts.js'
import { chatContainers } from '../composables/chat/state.js'
import { effectiveReduceMotion } from '../composables/use-app-settings.js'

// A new conversation carries its draft id in the URL from the start, so sending its first message does
// not change the page: every entry point lands on a workspace's draft instead of on `/`.
const homeRoute: RouteRecordRaw = {
  path: '/',
  redirect: (to) => {
    const requested = typeof to.query.container === 'string' ? to.query.container : ''
    const containerId = chatContainers.value.some((entry) => entry.id === requested)
      ? requested
      : defaultChatContainerId

    return { path: `/sessions/${draftIdFor(containerId)}` }
  },
}

const withHome = (records: RouteRecordRaw[]) => [homeRoute, ...setupLayouts(records)]

export const router = createRouter({
  history: createWebHashHistory(),
  routes: withHome(routes),
})

useViewTransition(router, {
  shouldTransition: () => !effectiveReduceMotion.value,
})

if (import.meta.hot) {
  // vue-router replaces every record with the raw generated routes on a page edit, and the layout
  // wrappers setupLayouts() built at startup are not in that module, so rebuilding them here keeps
  // the layout mounted across HMR instead of dropping it with the records.
  handleHotUpdate(router, (nextRoutes: RouteRecordRaw[]) => {
    router.clearRoutes()

    for (const route of withHome(nextRoutes)) {
      router.addRoute(route)
    }
  })
}
