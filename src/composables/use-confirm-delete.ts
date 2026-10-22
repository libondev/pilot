import { ref, shallowRef } from 'vue'
import { errorText } from '../i18n/errors.js'

/**
 * The state behind a "delete this?" dialog: one target, one busy flag and one error. Both the chat
 * page and the provider list ask the same question, so they ask it the same way.
 */
export const useConfirmDelete = <T>(
  remove: (target: T) => Promise<void>,
  onDeleted?: (target: T) => Promise<void> | void,
) => {
  const open = ref(false)
  // shallowRef: the target is a readonly view of a nested object, and proxying it would only add cost
  const target = shallowRef<T | null>(null)
  const deleting = ref(false)
  const error = ref('')

  const ask = (value: T) => {
    target.value = value
    error.value = ''
    open.value = true
  }

  const cancel = () => {
    open.value = false
    target.value = null
  }

  const confirm = async () => {
    const value = target.value

    if (value === null) {
      return
    }

    deleting.value = true
    error.value = ''

    try {
      await remove(value)
      open.value = false
      target.value = null
      await onDeleted?.(value)
    } catch (cause) {
      // The dialog stays open so the reason is visible and the action can be retried
      error.value = errorText(cause)
    } finally {
      deleting.value = false
    }
  }

  return { open, target, deleting, error, ask, cancel, confirm }
}
