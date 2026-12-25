import type { RouteRecordRaw } from 'vue-router'
import { createRouter, createWebHashHistory } from 'vue-router'
import { defaultChatContainerId } from '../../shared/chat/chat.js'
import { draftIdFor } from '../composables/chat/drafts.js'
import { chatContainers } from '../composables/chat/state.js'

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

// Both pages stay chunks: the entry must paint the shell and sidebar before the conversation code
// is parsed. main.ts starts the conversation chunk's load as soon as startup begins.
const routes: RouteRecordRaw[] = [
  homeRoute,
  {
    path: '/sessions/:id',
    name: '/sessions/[id]',
    component: () => import('../pages/sessions/[id].vue'),
  },
  {
    path: '/settings',
    name: '/settings',
    component: () => import('../pages/settings.vue'),
    meta: { sidebar: 'settings' },
  },
]

export const router = createRouter({
  history: createWebHashHistory(),
  routes,
})
