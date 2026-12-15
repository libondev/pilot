import { computed, shallowRef } from 'vue'
import { electronApi as api } from '../ipc/electron-api.js'
import { appSettings } from './use-app-settings.js'

// The downloads folder is the fallback the main process uses, and only it can name that path.
// Requested lazily on first fallback read: users with a custom default dir never pay for this IPC.
const downloads = shallowRef('')
let requested = false

const loadDownloads = () => {
  if (requested || !api) {
    return
  }

  requested = true
  void api.settings
    .downloadsDir()
    .then((path) => {
      downloads.value = path
    })
    .catch(() => {
      requested = false
    })
}

export const defaultWorkspaceDir = computed(() => {
  const configured = appSettings.value.defaultWorkspaceDir

  if (configured) {
    return configured
  }

  loadDownloads()

  return downloads.value
})
