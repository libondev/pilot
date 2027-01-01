/**
 * Unwraps Vue proxies and deep-copies plain containers before `contextBridge` structured-clones IPC
 * arguments. Rejects cycles with the offending path.
 */
const isPlainObject = (value: object) => {
  const prototype: unknown = Object.getPrototypeOf(value)

  return prototype === Object.prototype || prototype === null
}

/** Unwraps Vue 3 reactive/readonly proxies without importing Vue into shared/main bundles. */
const unwrapProxy = <T>(value: T): T => {
  let current: unknown = value

  while (current !== null && typeof current === 'object') {
    // Vue 3.5's `has` trap omits `__v_raw`, so read the property directly.
    const raw = (current as { __v_raw?: unknown }).__v_raw

    if (raw === undefined || raw === current) {
      break
    }

    current = raw
  }

  return current as T
}

const formatPath = (segments: readonly (string | number)[]) => {
  let text = 'value'

  for (const segment of segments) {
    text += typeof segment === 'number' ? `[${segment}]` : `.${segment}`
  }

  return text
}

const plainCycleError = (segments: readonly (string | number)[]) =>
  new Error(`plain(): cycle at ${formatPath(segments)}; IPC payloads must be trees, not graphs`)

const plainInner = <T>(value: T, seen: Set<object>, path: (string | number)[]): T => {
  const target = unwrapProxy(value)

  if (target === null || typeof target !== 'object') {
    return target
  }

  if (Array.isArray(target)) {
    if (seen.has(target)) {
      throw plainCycleError(path)
    }

    seen.add(target)

    try {
      const copy: unknown[] = []

      for (let index = 0; index < target.length; index++) {
        path.push(index)
        copy.push(plainInner(target[index], seen, path))
        path.pop()
      }

      return copy as T
    } finally {
      seen.delete(target)
    }
  }

  if (target instanceof Map) {
    if (seen.has(target)) {
      throw plainCycleError(path)
    }

    seen.add(target)

    try {
      const copy = new Map<unknown, unknown>()
      let index = 0

      for (const [k, v] of target.entries()) {
        path.push(index++)
        copy.set(plainInner(k, seen, path), plainInner(v, seen, path))
        path.pop()
      }

      return copy as T
    } finally {
      seen.delete(target)
    }
  }

  if (target instanceof Set) {
    if (seen.has(target)) {
      throw plainCycleError(path)
    }

    seen.add(target)

    try {
      const copy = new Set<unknown>()
      let index = 0

      for (const entry of target.values()) {
        path.push(index++)
        copy.add(plainInner(entry, seen, path))
        path.pop()
      }

      return copy as T
    } finally {
      seen.delete(target)
    }
  }

  if (isPlainObject(target)) {
    if (seen.has(target)) {
      throw plainCycleError(path)
    }

    seen.add(target)

    try {
      const copy: Record<string, unknown> = {}

      for (const key of Object.keys(target)) {
        path.push(key)
        const next = plainInner((target as Record<string, unknown>)[key], seen, path)
        path.pop()

        if (key === '__proto__') {
          Object.defineProperty(copy, key, {
            value: next,
            enumerable: true,
            configurable: true,
            writable: true,
          })
        } else {
          copy[key] = next
        }
      }

      return copy as T
    } finally {
      seen.delete(target)
    }
  }

  return target
}

export const plain = <T>(value: T): T => plainInner(value, new Set(), [])

/**
 * Unwraps Vue proxies for `contextBridge` with copy-on-write: subtrees containing no proxies
 * keep their original references, avoiding redundant deep clones before structured cloning.
 */
const unwrapForIpcInner = <T>(value: T, seen: Set<object>, path: (string | number)[]): T => {
  const target = unwrapProxy(value)

  if (target === null || typeof target !== 'object') {
    return target
  }

  const wasProxy = target !== value

  if (Array.isArray(target)) {
    if (seen.has(target)) {
      throw plainCycleError(path)
    }

    seen.add(target)

    try {
      let copy: unknown[] | undefined

      for (let index = 0; index < target.length; index++) {
        const entry = target[index]
        path.push(index)
        const next = unwrapForIpcInner(entry, seen, path)
        path.pop()

        if (next !== entry || (wasProxy && !copy)) {
          if (!copy) {
            copy = target.slice(0, index)
          }
        }

        if (copy) {
          copy.push(next)
        }
      }

      if (copy) {
        return copy as T
      }

      return (wasProxy ? target.slice() : target) as T
    } finally {
      seen.delete(target)
    }
  }

  if (target instanceof Map) {
    if (seen.has(target)) {
      throw plainCycleError(path)
    }

    seen.add(target)

    try {
      let changed = wasProxy
      const entries: [unknown, unknown][] = []
      let index = 0

      for (const [k, v] of target.entries()) {
        path.push(index++)
        const nextKey = unwrapForIpcInner(k, seen, path)
        const nextVal = unwrapForIpcInner(v, seen, path)
        path.pop()

        if (nextKey !== k || nextVal !== v) {
          changed = true
        }

        entries.push([nextKey, nextVal])
      }

      return (changed ? new Map(entries) : target) as T
    } finally {
      seen.delete(target)
    }
  }

  if (target instanceof Set) {
    if (seen.has(target)) {
      throw plainCycleError(path)
    }

    seen.add(target)

    try {
      let changed = wasProxy
      const entries: unknown[] = []
      let index = 0

      for (const entry of target.values()) {
        path.push(index++)
        const next = unwrapForIpcInner(entry, seen, path)
        path.pop()

        if (next !== entry) {
          changed = true
        }

        entries.push(next)
      }

      return (changed ? new Set(entries) : target) as T
    } finally {
      seen.delete(target)
    }
  }

  if (isPlainObject(target)) {
    if (seen.has(target)) {
      throw plainCycleError(path)
    }

    seen.add(target)

    try {
      const record = target as Record<string, unknown>
      const keys = Object.keys(record)
      let copy: Record<string, unknown> | undefined

      for (let i = 0; i < keys.length; i++) {
        const key = keys[i]!
        const entry = record[key]
        path.push(key)
        const next = unwrapForIpcInner(entry, seen, path)
        path.pop()

        if (next !== entry || (wasProxy && !copy)) {
          if (!copy) {
            copy = {}

            for (let j = 0; j < i; j++) {
              const prevKey = keys[j]!
              const prevVal = record[prevKey]

              if (prevKey === '__proto__') {
                Object.defineProperty(copy, prevKey, {
                  value: prevVal,
                  enumerable: true,
                  configurable: true,
                  writable: true,
                })
              } else {
                copy[prevKey] = prevVal
              }
            }
          }
        }

        if (copy) {
          if (key === '__proto__') {
            Object.defineProperty(copy, key, {
              value: next,
              enumerable: true,
              configurable: true,
              writable: true,
            })
          } else {
            copy[key] = next
          }
        }
      }

      if (copy) {
        return copy as T
      }

      return (wasProxy ? { ...record } : target) as T
    } finally {
      seen.delete(target)
    }
  }

  return target
}

export const unwrapForIpc = <T>(value: T): T => unwrapForIpcInner(value, new Set(), [])
