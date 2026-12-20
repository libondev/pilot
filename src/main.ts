import { createApp } from 'vue'
import App from './App.vue'
import { initChat } from './composables/chat/conversations.js'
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

const bootstrap = async () => {
  watchForFailures()

  // Settings decide locale and motion before first paint; chat lists hydrate without blocking mount.
  await initAppSettings()
  const chatReady = initChat()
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
