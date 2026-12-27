import { createApp } from 'vue'
import App from './App.vue'
import { initChat } from './composables/chat/conversations.js'
import { prefetchChatSession } from './composables/chat/session.js'
import { initAppSettings, trackLastRoute } from './composables/use-app-settings.js'
import { initConnections } from './composables/use-connections.js'
import { i18n } from './i18n/index.js'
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

  // Kick off settings, lists, and initial session prefetch in parallel before waiting on settings
  // so locale, zoom, fonts, and motion still apply before the first painted frame.
  const settingsReady = initAppSettings()
  const chatReady = initChat()

  if (sessionId) {
    prefetchChatSession(sessionId)
  }

  const connectionsReady = initConnections()
  await settingsReady
  trackLastRoute(router)

  const app = createApp(App)

  app.use(i18n)
  app.use(router)

  await app.mount('#app').$nextTick()
  void import('./ipc/agent-bridge.js').then(({ startAgentBridge }) => startAgentBridge())
  void chatReady
  void connectionsReady
}

void bootstrap()
