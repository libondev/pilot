import { readonly, ref } from 'vue'

/**
 * A list the main process produces for one scope — a workspace's roots — where a read for a scope the
 * user has already left may land after the one that replaced it. The newest read wins, and a failed
 * read empties the list: showing another workspace's entries would be worse than showing none.
 */
export const createScopedList = <T, K = readonly string[]>(
  load: (key: K) => Promise<readonly T[]>,
) => {
  const rows = ref<readonly T[]>([])
  let generation = 0

  const read = async (key: K) => {
    const current = (generation += 1)

    try {
      const next = await load(key)

      if (current === generation) {
        rows.value = next
      }
    } catch {
      if (current === generation) {
        rows.value = []
      }
    }
  }

  return { rows: readonly(rows), read }
}
