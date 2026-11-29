import type { ElectronApi } from '../../shared/ipc/ipc-api.js'
import { electronApi } from './electron-api.js'

/** Runs `action` with the preload bridge; undefined when the page has no bridge (browser dev server). */
export const whenApi = async <T>(
  action: (api: ElectronApi) => Promise<T>,
): Promise<T | undefined> => (electronApi ? action(electronApi) : undefined)

/** As `whenApi`, but a failure goes to `onError` and answers `fallback`. */
export const withApi = async <T>(
  action: (api: ElectronApi) => Promise<T>,
  fallback: T,
  onError: (cause: unknown) => void,
): Promise<T> => {
  if (!electronApi) {
    return fallback
  }

  try {
    return await action(electronApi)
  } catch (cause) {
    onError(cause)

    return fallback
  }
}
