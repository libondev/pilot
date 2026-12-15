import { onMounted, readonly, shallowRef } from 'vue'
import { errorText } from '../i18n/errors.js'
import { withApi } from '../ipc/action.js'

/** Install state for the CLI; the page owns the row layout. */
export const useCliInstaller = () => {
  const installed = shallowRef(false)
  const busy = shallowRef(false)
  const error = shallowRef('')

  const report = (cause: unknown) => {
    error.value = errorText(cause)
  }

  const toggle = async (value: unknown) => {
    busy.value = true
    error.value = ''

    installed.value = await withApi(
      async (api) => {
        await (value ? api.cli.install() : api.cli.uninstall())

        return api.cli.status()
      },
      installed.value,
      report,
    )

    busy.value = false
  }

  const refresh = async () => {
    installed.value = await withApi((api) => api.cli.status(), installed.value, report)
  }

  onMounted(refresh)

  return {
    installed: readonly(installed),
    busy: readonly(busy),
    error: readonly(error),
    toggle,
  }
}
