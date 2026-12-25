import { createApp } from 'vue'
import App from './App.vue'
import { initChat } from './composables/chat/conversations.js'
import { prefetchChatSession } from './composables/chat/session.js'
import { initAppSettings, trackLastRoute } from './composables/use-app-settings.js'
import { initConnections } from './composables/use-connections.js'
import { i18n } from './i18n/index.js'
import { startAgentBridge } from './ipc/agent-bridge.js'
import { electronApi as api } from './ipc/electron-api.js'
import { router } from './router/index.js'
import './styles/global.css'

// An uncaught failure leaves no trace the user can report, so it goes to the app log; the window
// keeps running, which is what the default handlers would do anyway.
const watchForFailures = () => {
  const report = (message: string, detail: string) => api?.log.error(message, detail)

  window.addEventListener('error', (event) => {
    const error: unknown = event.error

    report(
      event.message || 'uncaught error in the renderer',
      error instanceof Error ? (error.stack ?? error.message) : String(error),
    )
  })

  window.addEventListener('unhandledrejection', (event: PromiseRejectionEvent) => {
    const reason: unknown = event.reason

    report(
      'unhandled rejection in the renderer',
      reason instanceof Error ? (reason.stack ?? reason.message) : String(reason),
    )
  })
}

const initialPath = () => window.location.hash.slice(1).split('?')[0] ?? ''

const sessionIdInHash = (path: string) => {
  const match = /^\/sessions\/([^/]+)$/.exec(path)

  try {
    return match ? decodeURIComponent(match[1]!) : undefined
  } catch {
    return undefined
  }
}

const bootstrap = async () => {
  watchForFailures()

  const path = initialPath()
  const sessionId = sessionIdInHash(path)

  // The conversation page chunk loads in parallel with settings and the list reads, so the shell and
  // sidebar still paint first while the page code is already on its way.
  if (path !== '/settings') {
    void import('./pages/sessions/[id].vue')
  }

  // Settings decide locale and motion before first paint; chat lists hydrate without blocking mount.
  await initAppSettings()

  // The list read goes first so the sidebar is up as soon as the window paints.
  const chatReady = initChat()

  if (sessionId) {
    prefetchChatSession(sessionId)
  }

  const connectionsReady = initConnections()
  trackLastRoute(router)

  const app = createApp(App)

  app.use(i18n)
  app.use(router)

  await app.mount('#app').$nextTick()
  startAgentBridge()
  void chatReady
  void connectionsReady
}

void bootstrap()
