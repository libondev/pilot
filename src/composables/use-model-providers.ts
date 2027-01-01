import type { CredentialInfo, ProtectorAvailability } from '../../shared/credentials/credentials.js'
import type {
  ModelProvider,
  ModelProvidersState,
  ProviderDraft,
} from '../../shared/providers/model-provider-schema.js'
import { computed, onScopeDispose, shallowReadonly, shallowRef } from 'vue'
import { useI18n } from 'vue-i18n'
import { errorText } from '../i18n/errors.js'
import { whenApi, withApi } from '../ipc/action.js'
import { electronApi as api } from '../ipc/electron-api.js'

export const keyringMessageOf = (
  state: ProtectorAvailability,
  t: (key: string) => string,
): string => {
  if (state.available) {
    return ''
  }

  return t(
    state.reason === 'insecure'
      ? 'settings.providers.keyUnavailableInsecure'
      : 'settings.providers.keyUnavailable',
  )
}

// The renderer only ever sees provider metadata and key hints. There is deliberately no IPC channel
// that returns a decrypted key, so keeping this state in memory is safe.
export const useModelProviders = () => {
  const { t } = useI18n()

  const providers = shallowRef<ModelProvider[]>([])
  const credentials = shallowRef<Record<string, CredentialInfo>>({})
  const availability = shallowRef<ProtectorAvailability>({ available: true })
  const error = shallowRef('')
  const loading = shallowRef(false)

  /**
   * The saved key metadata for a provider; `credentialId` names the entry, and a provider without one has
   * no key yet, unlike a key whose entry has gone missing.
   */
  const credentialOf = (provider: { credentialId?: string }) =>
    provider.credentialId ? credentials.value[provider.credentialId] : undefined

  /** The provider list and the editor share one wording for a keyring that cannot hold a secret. */
  const keyringMessage = computed(() => keyringMessageOf(availability.value, t))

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
      (client) => client.credentials.status(),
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

  const release = api?.models.onChange(apply)

  onScopeDispose(() => release?.())

  const refreshModelProviders = async () => {
    error.value = ''
    loading.value = true

    const [models] = await Promise.all([
      withApi(
        (client) => client.models.get(),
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

  const saveModelProvider = async (draft: ProviderDraft) => {
    // The only door to the channel, so this is where reactive state stops: a proxy cannot be cloned.
    const next = await whenApi((client) => client.models.save(draft))

    if (next) {
      apply(next)
      await refreshStatus()
    }
  }

  const setProviderDisabled = async (id: string, disabled: boolean) => {
    const next = await whenApi((client) => client.models.setDisabled(id, disabled))

    if (next) {
      apply(next)
    }
  }

  const deleteModelProvider = async (id: string) => {
    const next = await whenApi((client) => client.models.delete(id))

    if (next) {
      apply(next)
      await refreshStatus()
    }
  }

  return {
    modelProviders: shallowReadonly(providers),
    credentialAvailability: shallowReadonly(availability),
    modelProvidersError: shallowReadonly(error),
    modelProvidersLoading: shallowReadonly(loading),
    credentialOf,
    keyringMessage,
    refreshModelProviders,
    saveModelProvider,
    setProviderDisabled,
    deleteModelProvider,
  }
}
