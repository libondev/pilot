import { createApp } from 'vue'
import App from './App.vue'
import { initChat } from './composables/chat/conversations.js'
import { initAppSettings, trackLastRoute } from './composables/use-app-settings.js'
import { i18n } from './i18n/index.js'
import { router } from './router'
import './styles/global.css'

const bootstrap = async () => {
  // Both must finish before the first paint: the settings decide the locale and the motion override,
  // and the chat lists decide what the sidebar and the home page show.
  await Promise.all([initAppSettings(), initChat()])
  trackLastRoute(router)

  const app = createApp(App)

  app.use(i18n)
  app.use(router)

  await app.mount('#app').$nextTick()
}

void bootstrap()
