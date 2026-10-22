/**
 * Everything that crosses the IPC boundary has to be a plain value.
 *
 * `ipcRenderer.invoke` structure-clones its arguments, and a structure clone cannot copy a Proxy.
 * Vue hands proxies out of `ref`/`reactive` and from every prop typed with an object, so a payload
 * that came straight from component state fails with the unhelpful "An object could not be cloned."
 * before the main process ever sees the call.
 *
 * Wrap object payloads in `plain()` at the call site. Payloads built as an object literal in the same
 * expression are already plain and can be passed as they are.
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
