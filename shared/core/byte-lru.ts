/** Byte-budget LRU cache that always retains the most recently inserted entry even if it exceeds the budget. */
export const createByteLru = <V>(maxBytes: number, sizeOf: (value: V) => number) => {
  const entries = new Map<string, V>()
  let bytes = 0

  const get = (key: string): V | undefined => {
    const value = entries.get(key)

    if (value === undefined) {
      return undefined
    }

    entries.delete(key)
    entries.set(key, value)

    return value
  }

  const set = (key: string, value: V): V => {
    const previous = entries.get(key)

    if (previous !== undefined) {
      bytes -= sizeOf(previous)
    }

    entries.delete(key)
    entries.set(key, value)
    bytes += sizeOf(value)

    for (const [oldest, entry] of entries) {
      if (bytes <= maxBytes || oldest === key) {
        break
      }

      entries.delete(oldest)
      bytes -= sizeOf(entry)
    }

    return value
  }

  return { get, set, peek: (key: string) => entries.get(key) }
}

export const imageThumbEdge = 256
export const imageCacheKey = (messageId: string, partId: string) => `${messageId}:${partId}`
