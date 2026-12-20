import type { SettingsWorkspace } from '../../../shared/settings/workspaces.js'
import { computed } from 'vue'
import { chatContainers } from '../chat/state.js'

/**
 * Every saved workspace: each contributes the `.agents` folder a conversation there reads. The roots
 * are copied because an IPC argument is structure-cloned, and a clone cannot copy a proxy.
 */
export const useSettingsWorkspaces = () =>
  computed<SettingsWorkspace[]>(() =>
    chatContainers.value
      .filter((entry) => entry.kind !== 'default' && entry.roots.length > 0)
      .map((entry) => ({
        id: entry.id,
        name: entry.name,
        roots: entry.roots.map((root) => root.path),
        locations: entry.roots.map((root) => ({
          connectionId: root.connectionId,
          path: root.path,
        })),
      })),
  )
