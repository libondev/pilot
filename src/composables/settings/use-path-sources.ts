import type { PathSourceEntry } from '../../../shared/settings/path-source.js'
import type { ActionRun } from './use-action-error.js'
import { computed, shallowRef } from 'vue'
import { electronApi as api } from '../../ipc/electron-api.js'
import { appSettings, setSetting } from '../use-app-settings.js'

/** A stored list of paths with a switch each, shared by the instruction, skill and command sections. */
type PathSourceSetting = 'commandSources' | 'instructionFiles' | 'skillSources'

/** What a picker answered: the paths to add, and the ones it would not take, with why. */
export type PickedSources = { paths: string[]; refused?: string[] }

export const usePathSources = (
  name: PathSourceSetting,
  pick: (client: NonNullable<typeof api>) => Promise<PickedSources>,
  { trash = true, run }: { trash?: boolean; run: ActionRun },
) => {
  const entries = computed<readonly PathSourceEntry[]>(() => appSettings.value[name])
  const paths = computed(() => entries.value.map((entry) => entry.path))
  /** The picker's own refusal, in its own words: a folder it would not take is not a silent no-op. */
  const refused = shallowRef<string[]>([])

  const add = () =>
    run(async () => {
      if (!api) {
        return
      }

      const answer = await pick(api)
      const added = answer.paths.filter((path) => !paths.value.includes(path))

      refused.value = answer.refused ?? []

      if (added.length) {
        await setSetting(name, [
          ...entries.value,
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

      await unlist(path)
    })

    return !failed
  }

  /** Drops the reference and leaves the folder alone: for a folder the user still owns. */
  const unlist = async (path: string) => {
    await setSetting(
      name,
      entries.value.filter((entry) => entry.path !== path),
    )
  }

  const toggle = (path: string, value: unknown) => {
    if (typeof value === 'boolean') {
      void setSetting(
        name,
        entries.value.map((entry) => (entry.path === path ? { ...entry, enabled: value } : entry)),
      )
    }
  }

  return { entries, paths, add, remove, unlist, toggle, refused }
}
