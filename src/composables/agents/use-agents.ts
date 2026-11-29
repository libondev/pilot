import type { AgentRow } from '../../../shared/agents/profile.js'
import type { SettingsWorkspace } from '../../../shared/settings/workspaces.js'
import type { Ref } from 'vue'
import { onScopeDispose, ref, watch } from 'vue'
import { errorText } from '../../i18n/errors.js'
import { electronApi as api } from '../../ipc/electron-api.js'
import { plain } from '../../ipc/plain.js'

/** The agents a set of workspaces can see: its own `.agents/agents`, then the user's, then the build's. */
export const useAgents = (workspaces: Ref<SettingsWorkspace[]>) => {
  const rows = ref<AgentRow[]>([])
  const loading = ref(true)
  const error = ref('')

  // A slow answer must not overwrite the list a newer request already produced
  let generation = 0

  const refresh = async () => {
    if (!api) {
      loading.value = false
      return
    }

    const current = (generation += 1)

    try {
      const next = await api.agents.list(plain(workspaces.value))

      if (current === generation) {
        rows.value = next
        error.value = ''
      }
    } catch (cause) {
      if (current === generation) {
        error.value = errorText(cause)
      }
    } finally {
      if (current === generation) {
        loading.value = false
      }
    }
  }

  // The list is keyed by what the answer depends on, so a workspace switch is a reload, not a cache
  const key = () =>
    workspaces.value
      .map((entry) => `${entry.id}:${entry.roots.join(',')}`)
      .sort()
      .join('|')

  watch(key, () => void refresh(), { immediate: true })

  const release = api?.agents.onChange(() => void refresh())

  onScopeDispose(() => release?.())

  return { rows, loading, error, refresh }
}
