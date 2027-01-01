import { onActivated, onMounted, shallowRef, watch } from 'vue'
import { errorText } from '../../i18n/errors.js'

/**
 * The load cycle every source section runs: on mount, and again whenever `deps` changes. A read
 * failure stays in `error` so an empty list is explained; `deps` is compared through its JSON form.
 * Triggers during a load share it and coalesce into one rerun afterwards, so the list is never
 * cleared or refetched concurrently.
 */
export const useSectionRefresh = (deps: () => readonly unknown[], load: () => Promise<void>) => {
  // The empty state waits for the first answer: a list that has not been read yet is not empty
  const loading = shallowRef(true)
  const error = shallowRef('')

  const loadOnce = async () => {
    try {
      await load()
      error.value = ''
    } catch (cause) {
      error.value = errorText(cause)
    } finally {
      loading.value = false
    }
  }

  let inFlight: Promise<void> | null = null
  let rerun = false

  const run = async () => {
    try {
      do {
        rerun = false
        await loadOnce()
      } while (rerun)
    } finally {
      inFlight = null
    }
  }

  const refresh = (): Promise<void> => {
    if (inFlight) {
      rerun = true

      return inFlight
    }

    inFlight = run()

    return inFlight
  }

  let activatedOnce = false

  onMounted(refresh)
  onActivated(() => {
    if (!activatedOnce) {
      activatedOnce = true

      return
    }

    void refresh()
  })
  watch(() => JSON.stringify(deps()), refresh)

  return { loading, error, refresh }
}
