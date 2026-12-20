import { useMessage } from 'pxd/composables/use-message'
import { errorText } from '../../i18n/errors.js'

/** Runs an action and reports whether it failed, its reason shown as a transient message. */
export type ActionRun = (action: () => Promise<unknown>) => Promise<boolean>

/** One section's action failures, shown as the copy `errorText` gives them. */
export const useActionError = () => {
  const run: ActionRun = async (action) => {
    try {
      await action()
      return false
    } catch (cause) {
      useMessage(errorText(cause), { variant: 'error' })
      return true
    }
  }

  return { run }
}
