import type { CredentialInfo, ProtectorAvailability } from '../../shared/credentials.js'
import type {
  ModelProvider,
  ModelProvidersState,
  ProviderDraft,
} from '../../shared/model-provider-schema.js'
import { readonly, ref } from 'vue'
import { errorText } from '../i18n/errors.js'

// The renderer only ever sees provider metadata and key hints. There is deliberately no IPC channel
// that returns a decrypted key, so keeping this state in memory is safe.
const api = window.electronAPI as Window['electronAPI'] | undefined

const providers = ref<ModelProvider[]>([])
const credentials = ref<Record<string, CredentialInfo>>({})
const availability = ref<ProtectorAvailability>({ available: true })
const error = ref('')
const loading = ref(false)

export const modelProviders = readonly(providers)
export const providerCredentials = readonly(credentials)
export const credentialAvailability = readonly(availability)
export const modelProvidersError = readonly(error)
export const modelProvidersLoading = readonly(loading)

const apply = (state: ModelProvidersState) => {
  providers.value = state.providers
  error.value = state.error ? errorText(state.error) : ''
}

const applyStatus = (status: {
  availability: ProtectorAvailability
  entries: CredentialInfo[]
}) => {
  availability.value = status.availability
  credentials.value = Object.fromEntries(status.entries.map((entry) => [entry.id, entry]))
}

const refreshStatus = async () => {
  if (!api) {
    return
  }

  try {
    applyStatus(await api.credentials.status())
  } catch (cause) {
    error.value = errorText(cause)
  }
}

let subscribed = false

const subscribeChanges = () => {
  if (subscribed || !api) {
    return
  }

  subscribed = true
  api.models.onChange((state) => apply(state))
}

export const refreshModelProviders = async () => {
  if (!api) {
    return
  }

  subscribeChanges()
  loading.value = true

  try {
    const [models, status] = await Promise.all([api.models.get(), api.credentials.status()])
    apply(models)
    applyStatus(status)
  } catch (cause) {
    error.value = errorText(cause)
  } finally {
    loading.value = false
  }
}

export const saveModelProvider = async (draft: ProviderDraft) => {
  if (!api) {
    return
  }

  apply(await api.models.save(draft))
  await refreshStatus()
}

export const deleteModelProvider = async (id: string) => {
  if (!api) {
    return
  }

  apply(await api.models.delete(id))
  await refreshStatus()
}
