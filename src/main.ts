import { createApp } from 'vue'
import App from './App.vue'
import { initChat } from './composables/chat/conversations.js'
import { initAppSettings, trackLastRoute } from './composables/use-app-settings.js'
import { i18n } from './i18n/index.js'
import { startAgentBridge } from './ipc/agent-bridge.js'
import { electronApi as api } from './ipc/electron-api.js'
import { router } from './router'
import './styles/global.css'

/**
 * A failure nothing caught — a component, an event handler, a promise — is the one kind a user
 * cannot report usefully, because it leaves no trace they can see. It goes to the app log; the
 * window keeps running, which is what the default handlers would have done anyway.
 */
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

  // Both must finish before the first paint: the settings decide the locale and the motion override,
  // and the chat lists decide what the sidebar and the home page show.
  await Promise.all([initAppSettings(), initChat()])
  trackLastRoute(router)

  const app = createApp(App)

  app.use(i18n)
  app.use(router)

  await app.mount('#app').$nextTick()
  startAgentBridge()
}

void bootstrap()
