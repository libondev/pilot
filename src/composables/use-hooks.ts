import type {
  HookConfig,
  HookInput,
  HookNotice,
  HookRunRecord,
  HookState,
  HookTrustedRoot,
} from '../../shared/hooks/types.js'
import { onScopeDispose, shallowReadonly, shallowRef } from 'vue'
import { errorText } from '../i18n/errors.js'
import { whenApi } from '../ipc/action.js'
import { electronApi as api } from '../ipc/electron-api.js'

const emptyState = (): HookState => ({ hooks: [], warnings: [], trustedRoots: [], records: [] })

export const useHooks = () => {
  const state = shallowRef<HookState>(emptyState())
  const error = shallowRef('')
  const loading = shallowRef(false)
  const lastRecord = shallowRef<HookRunRecord | null>(null)
  const lastNotice = shallowRef<HookNotice | null>(null)

  const apply = (next: Awaited<ReturnType<NonNullable<typeof api>['hooks']['get']>>) => {
    state.value = next.value
    error.value = next.error ? errorText(next.error) : ''
  }

  const releases = api
    ? [
        api.hooks.onChange(apply),
        api.hooks.onRecord((records) => {
          const batch = Array.isArray(records) ? records : []
          const latest = batch.at(-1)

          if (latest) {
            lastRecord.value = latest
          }

          if (batch.length) {
            // A batch arrives oldest first; the list reads newest first
            state.value = {
              ...state.value,
              records: [...batch.slice().reverse(), ...state.value.records].slice(0, 100),
            }
          }
        }),
        api.hooks.onNotice((notice) => {
          lastNotice.value = notice
        }),
      ]
    : []

  onScopeDispose(() => {
    for (const release of releases) {
      release()
    }
  })

  const refreshHooks = async () => {
    if (!api) {
      return
    }

    error.value = ''
    loading.value = true

    try {
      apply(await api.hooks.get())
    } catch (cause) {
      error.value = errorText(cause)
    } finally {
      loading.value = false
    }
  }

  const saveUserHooks = async (config: HookConfig) => {
    const next = await whenApi((client) => client.hooks.save(config))

    if (next) {
      apply(next)
    }
  }

  const trustHookRoot = async (root: HookTrustedRoot) => {
    const next = await whenApi((client) => client.hooks.trust(root))

    if (next) {
      apply(next)
    }
  }

  const untrustHookRoot = async (root: HookTrustedRoot) => {
    const next = await whenApi((client) => client.hooks.untrust(root))

    if (next) {
      apply(next)
    }
  }

  const clearHookRecords = async () => {
    const next = await whenApi((client) => client.hooks.clearRecords())

    if (next) {
      apply(next)
      lastRecord.value = null
    }
  }

  const testHook = async (id: string, handlerIndex: number, sample: HookInput) => {
    error.value = ''

    const record = await whenApi((client) => client.hooks.test(id, handlerIndex, sample))

    if (record) {
      lastRecord.value = record
    }
  }

  return {
    hooks: shallowReadonly(state),
    hooksError: shallowReadonly(error),
    hooksLoading: shallowReadonly(loading),
    hookLastRecord: shallowReadonly(lastRecord),
    hookLastNotice: shallowReadonly(lastNotice),
    refreshHooks,
    saveUserHooks,
    trustHookRoot,
    untrustHookRoot,
    clearHookRecords,
    testHook,
  }
}
