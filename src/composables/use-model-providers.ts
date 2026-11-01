import type { CredentialInfo, ProtectorAvailability } from '../../shared/credentials/credentials.js'
import type {
  ModelProvider,
  ModelProvidersState,
  ProviderDraft,
} from '../../shared/providers/model-provider-schema.js'
import { computed, readonly, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { errorText } from '../i18n/errors.js'
import { electronApi as api } from '../ipc/electron-api.js'
import { plain } from '../ipc/plain.js'

// The renderer only ever sees provider metadata and key hints. There is deliberately no IPC channel
// that returns a decrypted key, so keeping this state in memory is safe.

const providers = ref<ModelProvider[]>([])
const credentials = ref<Record<string, CredentialInfo>>({})
const availability = ref<ProtectorAvailability>({ available: true })
const error = ref('')
const loading = ref(false)

const providerCredentials = readonly(credentials)
export const modelProviders = readonly(providers)
export const credentialAvailability = readonly(availability)
export const modelProvidersError = readonly(error)
export const modelProvidersLoading = readonly(loading)

/**
 * The saved key metadata for a provider. `credentialId` names the entry; a provider without one has
 * no key yet, which is different from a key whose entry has gone missing.
 */
export const credentialOf = (provider: { credentialId?: string }) =>
  provider.credentialId ? providerCredentials.value[provider.credentialId] : undefined

/**
 * The provider list and the editor show the same warning when the keyring cannot hold a secret, so
 * the wording is derived in one place instead of twice.
 */
export const useKeyringMessage = () => {
  const { t } = useI18n()

  return computed(() => {
    const state = availability.value

    if (state.available) {
      return ''
    }

    return t(
      state.reason === 'insecure'
        ? 'settings.providers.keyUnavailableInsecure'
        : 'settings.providers.keyUnavailable',
    )
  })
}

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
    api.log.error(
      'credential status read failed',
      cause instanceof Error ? (cause.stack ?? cause.message) : String(cause),
    )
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
  error.value = ''
  loading.value = true

  try {
    const [models] = await Promise.all([api.models.get(), refreshStatus()])
    apply(models)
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

  // This composable is the only door to the channel, so it is also where reactive state stops: the
  // form keeps its draft in a `ref`, and a proxy cannot be structure-cloned.
  apply(await api.models.save(plain(draft)))
  await refreshStatus()
}

export const setProviderDisabled = async (id: string, disabled: boolean) => {
  if (!api) {
    return
  }

  apply(await api.models.setDisabled(id, disabled))
}

export const testModelProvider = (id: string) => api?.models.test(id)

export const deleteModelProvider = async (id: string) => {
  if (!api) {
    return
  }

  apply(await api.models.delete(id))
  await refreshStatus()
}
