import type { PathSourceEntry } from '../../../shared/settings/path-source.js'
import { computed, ref } from 'vue'
import { errorText } from '../../i18n/errors.js'
import { electronApi as api } from '../../ipc/electron-api.js'
import { appSettings, setSetting } from '../use-app-settings.js'

/** A stored list of paths with a switch each, shared by the instruction, skill and command sections. */
export type PathSourceSetting = 'commandSources' | 'instructionFiles' | 'skillSources'

export const usePathSources = (
  name: PathSourceSetting,
  pick: (client: NonNullable<typeof api>) => Promise<string[]>,
  { trash = true }: { trash?: boolean } = {},
) => {
  const entries = computed<readonly PathSourceEntry[]>(() => appSettings.value[name])
  const paths = computed(() => entries.value.map((entry) => entry.path))

  const error = ref('')

  /** Runs a call and writes its reason into `error`; true when it failed. */
  const run = async (action: () => Promise<void>): Promise<boolean> => {
    try {
      await action()
      error.value = ''
      return false
    } catch (cause) {
      error.value = errorText(cause)
      return true
    }
  }

  /**
   * Copied field by field: an array out of reactive state carries proxies the IPC clone rejects.
   * Every write below goes through it, so that requirement lives in one place.
   */
  const plain = (list: readonly PathSourceEntry[]): PathSourceEntry[] =>
    list.map((entry) => ({ path: entry.path, enabled: entry.enabled }))

  const add = () =>
    run(async () => {
      if (!api) {
        return
      }

      const added = (await pick(api)).filter((path) => !paths.value.includes(path))

      if (added.length) {
        await setSetting(name, [
          ...plain(entries.value),
          ...added.map((path) => ({ path, enabled: true })),
        ])
      }
    })

  /** A trash move happens first, so a failure keeps the row; an unlist only drops the reference. */
  const remove = async (path: string): Promise<boolean> => {
    const client = api

    if (trash && !client) {
      return false
    }

    const failed = await run(async () => {
      if (trash && client) {
        await client.sources.trash(path)
      }

      await setSetting(name, plain(entries.value.filter((entry) => entry.path !== path)))
    })

    return !failed
  }

  const toggle = (path: string, value: unknown) => {
    if (typeof value === 'boolean') {
      void setSetting(
        name,
        plain(
          entries.value.map((entry) =>
            entry.path === path ? { ...entry, enabled: value } : entry,
          ),
        ),
      )
    }
  }

  return { entries, paths, error, run, add, remove, toggle }
}
