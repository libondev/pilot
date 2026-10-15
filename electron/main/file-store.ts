import { mkdirSync, realpathSync, watch, watchFile } from 'node:fs'
import { basename } from 'node:path'
import { settingsDir, type FileState } from '../../shared/settings-file.js'

export type FileStore<T> = {
  get: () => FileState<T>
  reload: () => void
  subscribe: (listener: (state: FileState<T>) => void) => () => void
}

const reloaders = new Map<string, () => void>()
let watching = false

// One watcher for the whole directory: watching a single file is inode-based on Linux and macOS, and
// the atomic rename that replaces it can leave the watch pointing at a deleted inode
const watchSettingsDir = () => {
  if (watching) {
    return
  }

  watching = true

  const dir = settingsDir()
  // Watching a missing directory throws, and this runs during startup
  mkdirSync(dir, { recursive: true })

  // realpathSync.native expands Windows 8.3 short names, which plain realpathSync does not: libuv
  // asserts and aborts the whole process on an event from a watch created from a short name.
  watch(realpathSync.native(dir), (_event, filename) => {
    if (filename) {
      // Exact names only: the .tmp an atomic write leaves behind must not read as a change
      reloaders.get(String(filename))?.()
    }
  })
}

// `read` parses the file and throws when it is unreadable; `fallback` is the value before the first
// read. The file, not a write call, is the event source, because the CLI writes it from its own process
export const createFileStore = <T>(file: string, read: () => T, fallback: T): FileStore<T> => {
  const name = basename(file)
  const listeners = new Set<(state: FileState<T>) => void>()
  let current: FileState<T> = { value: fallback, error: null }

  const reload = () => {
    let next: FileState<T>

    try {
      next = { value: read(), error: null }
    } catch (error) {
      // Keep the last readable value and hand the reason to consumers, so a broken file neither takes
      // the app down nor leaves the window silently stale
      console.error(`[settings] failed to reload ${name}:`, error)
      next = { value: current.value, error: error instanceof Error ? error.message : String(error) }
    }

    // Dropping identical state removes the duplicate event an atomic rename produces and the echo a
    // writer would otherwise receive of its own change
    if (JSON.stringify(next) === JSON.stringify(current)) {
      return
    }

    current = next

    for (const listener of listeners) {
      listener(current)
    }
  }

  reloaders.set(name, reload)
  watchSettingsDir()
  reload()

  // Backstop for a directory watcher that silently dies on a platform that cannot be tested here:
  // it only has to notice, so the interval is long and a poll with no change notifies nobody
  watchFile(file, { interval: 10_000, persistent: false }, reload)

  return {
    get: () => current,
    reload,
    subscribe: (listener) => {
      listeners.add(listener)

      return () => {
        listeners.delete(listener)
      }
    },
  }
}
