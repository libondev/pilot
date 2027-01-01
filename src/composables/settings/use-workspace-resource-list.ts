import type { SettingsWorkspace } from '../../../shared/settings/workspaces.js'
import type { Ref } from 'vue'
import { onScopeDispose, shallowRef, watch } from 'vue'
import { errorText } from '../../i18n/errors.js'

/** Reactive loader for workspace-scoped markdown resources backed by a list/onChange IPC pair. */
export const useWorkspaceResourceList = <T>(
  list: ((workspaces: SettingsWorkspace[]) => Promise<T[]>) | undefined,
  onChange: ((callback: () => void) => () => void) | undefined,
  workspaces: Ref<SettingsWorkspace[]>,
  enabled?: Ref<boolean>,
) => {
  const rows = shallowRef<T[]>([])
  const loading = shallowRef(true)
  const error = shallowRef('')

  // A slow answer must not overwrite the list a newer request already produced
  let generation = 0
  let activeKey: string | null = null
  let inflight: Promise<void> | null = null

  const refresh = () => {
    if (!list) {
      loading.value = false
      return Promise.resolve()
    }

    const current = (generation += 1)
    const task = (async () => {
      try {
        const next = await list(workspaces.value)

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
          inflight = null
        }
      }
    })()

    inflight = task

    return task
  }

  // The list is keyed by what the answer depends on, so a workspace switch is a reload, not a cache
  const key = () =>
    enabled && !enabled.value
      ? null
      : workspaces.value
          .map((entry) => `${entry.id}:${entry.roots.join(',')}`)
          .sort()
          .join('|')

  const reload = (nextKey: string) => {
    activeKey = nextKey
    rows.value = []
    error.value = ''
    loading.value = true

    return refresh()
  }

  watch(
    key,
    (value) => {
      if (value === null) {
        activeKey = null
        return
      }

      if (value !== activeKey) {
        void reload(value)
      }
    },
    { immediate: true },
  )

  const whenReady = () => {
    const value = key()

    if (value === null) {
      return Promise.resolve()
    }

    if (value !== activeKey) {
      return reload(value)
    }

    return inflight ?? Promise.resolve()
  }

  const release = onChange?.(() => {
    if (!enabled || enabled.value) {
      void refresh()
    }
  })

  onScopeDispose(() => release?.())

  return { rows, loading, error, refresh, whenReady }
}

type BuiltinRow = {
  id: string
  name: string
  description: string
  source: 'workspace' | 'global' | 'builtin'
  overridden?: unknown
}

/** A builtin entry's name and description are UI copy; the file's text is the model-facing one. */
export const useBuiltinCopy = (prefix: string) => {
  const i18n = useI18n()

  const textOf = (row: BuiltinRow, field: 'name' | 'description') => {
    const key = `${prefix}.${row.id}.${field}`
    const edited =
      field === 'description' &&
      typeof row.overridden === 'object' &&
      row.overridden !== null &&
      'description' in row.overridden &&
      typeof row.overridden.description === 'string' &&
      row.description !== row.overridden.description

    return row.source === 'builtin' && !edited && i18n.te(key) ? i18n.t(key) : row[field]
  }

  return {
    nameOf: (row: BuiltinRow) => textOf(row, 'name'),
    descriptionOf: (row: BuiltinRow) => textOf(row, 'description'),
  }
}
