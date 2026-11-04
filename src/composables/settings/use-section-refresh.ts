import { onMounted, ref, watch } from 'vue'

type Run = (action: () => Promise<void>) => Promise<boolean>

/**
 * The load cycle every source section runs: once on mount, and again whenever one of `deps` says
 * something it reads has changed. `deps` is compared through its JSON form, so a section lists every
 * value it depends on in one place instead of spreading the same condition over several watchers.
 */
export const useSectionRefresh = (
  run: Run,
  deps: () => readonly unknown[],
  load: () => Promise<void>,
) => {
  // The empty state waits for the first answer: a list that has not been read yet is not empty
  const loading = ref(true)

  const refresh = async () => {
    await run(load)
    loading.value = false
  }

  onMounted(refresh)
  watch(() => JSON.stringify(deps()), refresh)

  return { loading, refresh }
}
