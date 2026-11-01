import type { PathSourceEntry } from '../../../shared/settings/path-source.js'
import { computed, ref } from 'vue'
import { errorText } from '../../i18n/errors.js'
import { electronApi as api } from '../../ipc/electron-api.js'
import { containers, lastChat } from '../chat/state.js'
import { appSettings, setSetting } from '../use-app-settings.js'

/**
 * A stored list of paths with a switch each — instruction files, skill sources, command sources. The
 * three sections differ in what they load and how they show it; the list itself, and the rules for
 * changing it, are the same, so they live here once.
 */
export type PathSourceSetting = 'commandSources' | 'instructionFiles' | 'skillSources'

export const usePathSources = (
  name: PathSourceSetting,
  pick: (client: NonNullable<typeof api>) => Promise<string[]>,
) => {
  const entries = computed<readonly PathSourceEntry[]>(() => appSettings.value[name])
  const paths = computed(() => entries.value.map((entry) => entry.path))

  /** The section's one error slot: what it last failed at, cleared by the next call that works. */
  const error = ref('')

  /** Runs a call and writes its reason into the section's one error slot; true when it failed. */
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
   * Copied field by field: an array read out of reactive state carries proxies the IPC clone rejects.
   * Every write below goes through it, which is what keeps that requirement in one place.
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

  const remove = (path: string) =>
    void setSetting(name, plain(entries.value.filter((entry) => entry.path !== path)))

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

/**
 * The workspace the settings page reflects: the open conversation's, else the first one with roots.
 * A run only ever works inside one workspace, so the lists these pages show are scoped the same way.
 */
export const useWorkspaceRootPaths = () =>
  computed(() => {
    const id = lastChat.value?.containerId
    const container =
      containers.value.find((entry) => entry.id === id) ??
      containers.value.find((entry) => entry.kind !== 'default' && entry.roots.length > 0)

    // Spread: container roots come out of reactive state, and the IPC clone rejects proxies
    return container ? [...container.roots].map((root) => root.path) : []
  })
