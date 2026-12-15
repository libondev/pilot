import { onMounted, shallowRef, watch } from 'vue'

type Run = (action: () => Promise<void>) => Promise<boolean>

/**
 * The load cycle every source section runs: on mount, and again whenever `deps` changes. `deps` is
 * compared through its JSON form, so a section lists its dependencies in one place.
 */
export const useSectionRefresh = (
  run: Run,
  deps: () => readonly unknown[],
  load: () => Promise<void>,
) => {
  // The empty state waits for the first answer: a list that has not been read yet is not empty
  const loading = shallowRef(true)

  const refresh = async () => {
    await run(load)
    loading.value = false
  }

  onMounted(refresh)
  watch(() => JSON.stringify(deps()), refresh)

  return { loading, refresh }
}
