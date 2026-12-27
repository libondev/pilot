import { nextTick, shallowRef, watch } from 'vue'

/** The state behind renaming a row in place; what a rename commits is the caller's knowledge. */
export const useInlineRename = (options: {
  /** The label the row shows now; the box starts from it. */
  nameOf: (value: string) => string
  /** Applies the new name. Only called with a non-empty, changed one. */
  commit: (value: string, next: string) => void
}) => {
  const renaming = shallowRef('')
  const renameText = shallowRef('')
  const renameInput = shallowRef<HTMLInputElement | null>(null)

  const beginRename = (value: string) => {
    renaming.value = value
    renameText.value = options.nameOf(value)
  }

  watch(
    () => renaming.value,
    async (value) => {
      if (!value) {
        return
      }

      await nextTick()
      renameInput.value?.focus()
      renameInput.value?.select()
    },
  )

  const cancelRename = () => {
    renaming.value = ''
  }

  const commitRename = () => {
    const value = renaming.value

    if (!value) {
      return
    }

    renaming.value = ''

    const next = renameText.value.trim()

    if (!next || next === options.nameOf(value)) {
      return
    }

    options.commit(value, next)
  }

  return { renaming, renameText, renameInput, beginRename, cancelRename, commitRename }
}
