import { onMounted, readonly, ref } from 'vue'
import { errorText } from '../i18n/errors.js'
import { electronApi as api } from '../ipc/electron-api.js'

/**
 * Install state for the CLI. The page owns the row layout; this owns only the async work.
 */
export const useCliInstaller = () => {
  const installed = ref(false)
  const busy = ref(false)
  const error = ref('')

  const toggle = async (value: unknown) => {
    if (!api) {
      return
    }

    busy.value = true
    error.value = ''

    try {
      await (value ? api.cli.install() : api.cli.uninstall())
      installed.value = await api.cli.status()
    } catch (cause) {
      error.value = errorText(cause)
    } finally {
      busy.value = false
    }
  }

  const refresh = async () => {
    if (!api) {
      return
    }

    try {
      installed.value = await api.cli.status()
    } catch (cause) {
      error.value = errorText(cause)
    }
  }

  onMounted(refresh)

  return {
    installed: readonly(installed),
    busy: readonly(busy),
    error: readonly(error),
    toggle,
  }
}
