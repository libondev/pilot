import { computed, ref } from 'vue'
import { electronApi as api } from '../ipc/electron-api.js'
import { appSettings } from './use-app-settings.js'

// The downloads folder is the fallback the main process uses, and only it can name that path. Read
// once: the system does not move the folder while the app runs.
const downloads = ref('')

void api?.settings.downloadsDir().then((path) => {
  downloads.value = path
})

/** The folder a conversation without a workspace of its own writes generated files into. */
export const defaultWorkspaceDir = computed(
  () => appSettings.value.defaultWorkspaceDir || downloads.value,
)
