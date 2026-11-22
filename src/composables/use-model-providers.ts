import type { CredentialInfo, ProtectorAvailability } from '../../shared/credentials/credentials.js'
import type {
  ModelProvider,
  ModelProvidersState,
  ProviderDraft,
} from '../../shared/providers/model-provider-schema.js'
import { computed, readonly, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { errorText } from '../i18n/errors.js'
import { whenApi, withApi } from '../ipc/action.js'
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
 * The saved key metadata for a provider; `credentialId` names the entry, and a provider without one has
 * no key yet, unlike a key whose entry has gone missing.
 */
export const credentialOf = (provider: { credentialId?: string }) =>
  provider.credentialId ? providerCredentials.value[provider.credentialId] : undefined

/** The provider list and the editor share one wording for a keyring that cannot hold a secret. */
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
  const status = await withApi(
    (api) => api.credentials.status(),
    undefined,
    (cause) => {
      api?.log.error(
        'credential status read failed',
        cause instanceof Error ? (cause.stack ?? cause.message) : String(cause),
      )
    },
  )

  if (status) {
    applyStatus(status)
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
  subscribeChanges()
  error.value = ''
  loading.value = true

  const [models] = await Promise.all([
    withApi(
      (api) => api.models.get(),
      undefined,
      (cause) => {
        error.value = errorText(cause)
      },
    ),
    refreshStatus(),
  ])

  if (models) {
    apply(models)
  }

  loading.value = false
}

export const saveModelProvider = async (draft: ProviderDraft) => {
  // The only door to the channel, so this is where reactive state stops: a proxy cannot be cloned.
  const next = await whenApi((api) => api.models.save(plain(draft)))

  if (next) {
    apply(next)
    await refreshStatus()
  }
}

export const setProviderDisabled = async (id: string, disabled: boolean) => {
  const next = await whenApi((api) => api.models.setDisabled(id, disabled))

  if (next) {
    apply(next)
  }
}

export const deleteModelProvider = async (id: string) => {
  const next = await whenApi((api) => api.models.delete(id))

  if (next) {
    apply(next)
    await refreshStatus()
  }
}
