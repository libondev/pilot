import { shallowRef, watch } from 'vue'

/** Defers mounting an async modal component until the first time it opens. */
export const useLazyModal = () => {
  const open = shallowRef(false)
  const mounted = shallowRef(false)

  watch(open, (visible) => {
    if (visible) {
      mounted.value = true
    }
  })

  return { open, mounted }
}
