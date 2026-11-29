/**
 * Everything crossing the IPC boundary must be plain: `invoke` structure-clones its arguments, and a
 * clone cannot copy a Vue proxy. A payload straight from component state fails with "An object could
 * not be cloned." before the main process sees it; wrap object payloads in `plain()` at the call site.
 */
const isPlainObject = (value: object) => {
  const prototype: unknown = Object.getPrototypeOf(value)

  return prototype === Object.prototype || prototype === null
}

export const plain = <T>(value: T): T => {
  if (Array.isArray(value)) {
    return value.map((entry: unknown) => plain(entry)) as T
  }

  if (value !== null && typeof value === 'object' && isPlainObject(value)) {
    const copy: Record<string, unknown> = {}

    // Config payloads are trees, not graphs: no cycle check, but also no silent drop of keys that
    // hold `undefined`, which a JSON round trip would lose.
    for (const key of Object.keys(value)) {
      copy[key] = plain((value as Record<string, unknown>)[key])
    }

    return copy as T
  }

  return value
}
