/**
 * FNV-1a over UTF-16 code units, the same hash in both places that need a stable short id for a
 * hand-written file. Callers format the 32-bit value themselves: base 16 for an agent id, base 36
 * for a truncated tool name.
 */
export const fnv1a = (value: string): number => {
  let hash = 0x811c9dc5

  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193)
  }

  return hash >>> 0
}
