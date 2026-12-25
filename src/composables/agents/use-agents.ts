import type { AgentRow } from '../../../shared/agents/profile.js'
import type { SettingsWorkspace } from '../../../shared/settings/workspaces.js'
import type { Ref } from 'vue'
import { onScopeDispose, shallowRef, watch } from 'vue'
import { errorText } from '../../i18n/errors.js'
import { electronApi as api } from '../../ipc/electron-api.js'

/** The agents a set of workspaces can see: its own `.agents/agents`, then the user's, then the build's. */
export const useAgents = (workspaces: Ref<SettingsWorkspace[]>, enabled?: Ref<boolean>) => {
  const rows = shallowRef<AgentRow[]>([])
  const loading = shallowRef(true)
  const error = shallowRef('')

  // A slow answer must not overwrite the list a newer request already produced
  let generation = 0

  const refresh = async () => {
    if (!api) {
      loading.value = false
      return
    }

    const current = (generation += 1)

    try {
      const next = await api.agents.list(workspaces.value)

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
    enabled && !enabled.value
      ? null
      : workspaces.value
          .map((entry) => `${entry.id}:${entry.roots.join(',')}`)
          .sort()
          .join('|')

  watch(
    key,
    (value) => {
      if (value !== null) {
        void refresh()
      }
    },
    { immediate: true },
  )

  const release = api?.agents.onChange(() => {
    if (!enabled || enabled.value) {
      void refresh()
    }
  })

  onScopeDispose(() => release?.())

  return { rows, loading, error, refresh }
}
