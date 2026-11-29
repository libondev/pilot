import type {
  HookConfig,
  HookInput,
  HookNotice,
  HookRunRecord,
  HookState,
} from '../../shared/hooks/types.js'
import { readonly, ref } from 'vue'
import { errorText } from '../i18n/errors.js'
import { whenApi } from '../ipc/action.js'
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
  const next = await whenApi((api) => api.hooks.save(plain(config)))

  if (next) {
    apply(next)
  }
}

export const trustHookRoot = async (root: string) => {
  const next = await whenApi((api) => api.hooks.trust(root))

  if (next) {
    apply(next)
  }
}

export const untrustHookRoot = async (root: string) => {
  const next = await whenApi((api) => api.hooks.untrust(root))

  if (next) {
    apply(next)
  }
}

export const clearHookRecords = async () => {
  const next = await whenApi((api) => api.hooks.clearRecords())

  if (next) {
    apply(next)
    lastRecord.value = null
  }
}

export const testHook = async (id: string, handlerIndex: number, sample: HookInput) => {
  error.value = ''

  const record = await whenApi((api) => api.hooks.test(id, handlerIndex, plain(sample)))

  if (record) {
    lastRecord.value = record
  }
}
