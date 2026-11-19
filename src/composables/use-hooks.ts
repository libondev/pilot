import type {
  HookConfig,
  HookInput,
  HookNotice,
  HookRunRecord,
  HookState,
} from '../../shared/hooks/types.js'
import { readonly, ref } from 'vue'
import { errorText } from '../i18n/errors.js'
import { electronApi as api } from '../ipc/electron-api.js'
import { plain } from '../ipc/plain.js'

const emptyState = (): HookState => ({ hooks: [], warnings: [], trustedRoots: [], records: [] })

const state = ref<HookState>(emptyState())
const error = ref('')
const loading = ref(false)
const lastRecord = ref<HookRunRecord | null>(null)
const lastNotice = ref<HookNotice | null>(null)

export const hooks = readonly(state)
export const hooksError = readonly(error)
export const hooksLoading = readonly(loading)
export const hookLastRecord = readonly(lastRecord)
export const hookLastNotice = readonly(lastNotice)

let subscribed = false

const subscribe = () => {
  if (subscribed || !api) {
    return
  }

  subscribed = true
  api.hooks.onChange((next) => {
    state.value = next.value
    error.value = next.error ? errorText(next.error) : ''
  })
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
  })
  api.hooks.onNotice((notice) => {
    lastNotice.value = notice
  })
}

const apply = (next: Awaited<ReturnType<NonNullable<typeof api>['hooks']['get']>>) => {
  state.value = next.value
  error.value = next.error ? errorText(next.error) : ''
}

export const refreshHooks = async () => {
  if (!api) {
    return
  }

  subscribe()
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

export const saveUserHooks = async (config: HookConfig) => {
  if (!api) {
    return
  }

  apply(await api.hooks.save(plain(config)))
}

export const deleteHook = async (id: string) => {
  if (!api) {
    return
  }

  apply(await api.hooks.delete(id))
}

export const trustHookRoot = async (root: string) => {
  if (!api) {
    return
  }

  apply(await api.hooks.trust(root))
}

export const untrustHookRoot = async (root: string) => {
  if (!api) {
    return
  }

  apply(await api.hooks.untrust(root))
}

export const clearHookRecords = async () => {
  if (!api) {
    return
  }

  apply(await api.hooks.clearRecords())
  lastRecord.value = null
}

export const testHook = async (id: string, sample: HookInput) => {
  if (!api) {
    return
  }

  error.value = ''
  lastRecord.value = await api.hooks.test(id, plain(sample))
}
