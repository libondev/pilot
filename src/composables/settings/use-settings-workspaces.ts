import type { SettingsWorkspace } from '../../../shared/settings/workspaces.js'
import { computed } from 'vue'
import { containers } from '../chat/state.js'

/**
 * Every saved workspace, not just the open one: each one contributes the `.agents` folder a
 * conversation there reads. The default container has none, and the roots are copied out of reactive
 * state, because an IPC argument is structure-cloned and a clone cannot copy a proxy.
 */
export const useSettingsWorkspaces = () =>
  computed<SettingsWorkspace[]>(() =>
    containers.value
      .filter((entry) => entry.kind !== 'default' && entry.roots.length > 0)
      .map((entry) => ({
        id: entry.id,
        name: entry.name,
        roots: [...entry.roots].map((root) => root.path),
      })),
  )
