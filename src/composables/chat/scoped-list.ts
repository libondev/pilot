import { shallowReadonly, shallowRef } from 'vue'

/** A list produced per scope, where a read for a scope already left may land after its replacement. */
export const createScopedList = <T, K = readonly string[]>(
  load: (key: K) => Promise<readonly T[]>,
) => {
  const rows = shallowRef<readonly T[]>([])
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

  return { rows: shallowReadonly(rows), read }
}
