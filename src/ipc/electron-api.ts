import { unwrapForIpc } from '../../shared/ipc/plain.js'

/**
 * Unwraps every call's arguments on the renderer side of `contextBridge`: with context isolation
 * on, Electron structure-clones arguments across the bridge before preload code ever runs, so a
 * Vue proxy throws "An object could not be cloned." before preload can touch it.
 */
export const wrapElectronApi = <T>(target: T): T => {
  if (typeof target === 'function') {
    const fn = target as (...args: unknown[]) => unknown

    return ((...args: unknown[]) => fn(...args.map((arg) => unwrapForIpc(arg)))) as T
  }

  if (target !== null && typeof target === 'object') {
    const wrapped: Record<string, unknown> = {}

    for (const key of Object.keys(target)) {
      wrapped[key] = wrapElectronApi((target as Record<string, unknown>)[key])
    }

    return wrapped as T
  }

  return target
}

const rawApi = typeof window === 'undefined' ? undefined : window.electronAPI

/** The preload's bridge; undefined outside Electron, such as a plain browser against the dev server. */
export const electronApi = rawApi ? wrapElectronApi(rawApi) : undefined
