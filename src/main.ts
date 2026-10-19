import { createApp } from 'vue'
import App from './App.vue'
import { initAppSettings, trackLastRoute } from './composables/use-app-settings.js'
import { i18n } from './i18n/index.js'
import { router } from './router'
import './styles/global.css'

const bootstrap = async () => {
  await initAppSettings()
  trackLastRoute(router)

  const app = createApp(App)

  app.use(i18n)
  app.use(router)

  await app.mount('#app').$nextTick()
  postMessage({ payload: 'removeLoading' }, '*')
}

void bootstrap()
