import { shallowRef } from 'vue'
import { errorText } from '../../i18n/errors.js'

/** Runs an action and reports whether it failed, its reason already written into `error`. */
export type ActionRun = (action: () => Promise<unknown>) => Promise<boolean>

/** One section's action failures, shown as the copy `errorText` gives them. */
export const useActionError = () => {
  const error = shallowRef('')

  const run: ActionRun = async (action) => {
    try {
      await action()
      error.value = ''
      return false
    } catch (cause) {
      error.value = errorText(cause)
      return true
    }
  }

  return { error, run }
}
