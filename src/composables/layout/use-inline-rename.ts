import { nextTick, ref, shallowRef, watch } from 'vue'

/**
 * The state behind renaming a row in place: one open box, the text it holds, and the input it has to
 * hand focus to. What a row is called and how a rename lands are the caller's knowledge, so any list
 * of rows can reuse the box.
 */
export const useInlineRename = (options: {
  /** The label the row shows now; the box starts from it, and an unchanged name closes without a call. */
  nameOf: (value: string) => string
  /** Applies the new name. Only called with a non-empty, changed one. */
  commit: (value: string, next: string) => void
}) => {
  const renaming = ref('')
  const renameText = ref('')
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

  const commitRename = () => {
    const value = renaming.value

    renaming.value = ''

    const next = renameText.value.trim()

    // An empty or unchanged name closes the box without a call
    if (!next || next === options.nameOf(value)) {
      return
    }

    options.commit(value, next)
  }

  return { renaming, renameText, renameInput, beginRename, commitRename }
}
