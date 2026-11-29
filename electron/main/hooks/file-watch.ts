import type { FSWatcher } from 'node:fs'
import { watch } from 'node:fs'
import { basename } from 'node:path'
import { logWarn } from '../log.js'
import { emitHookEvent } from './emit.js'

const watchers = new Map<string, FSWatcher>()

/** SessionStart hooks can ask to watch files for the rest of the process lifetime. */
export const registerHookWatchPaths = (paths: readonly string[]) => {
  for (const path of paths) {
    if (!path || watchers.has(path)) {
      continue
    }

    try {
      const watcher = watch(path, () => {
        emitHookEvent('FileChanged', {
          hook_event_name: 'FileChanged',
          file_path: path,
          matcher: basename(path),
        })
      })

      watchers.set(path, watcher)
    } catch (error) {
      logWarn('hooks', `failed to watch ${path}`, error)
    }
  }
}

export const stopHookWatchers = () => {
  for (const watcher of watchers.values()) {
    watcher.close()
  }

  watchers.clear()
}
