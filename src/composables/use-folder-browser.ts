import type { ChatContainer } from '../../shared/chat/chat.js'
import type {
  RemoteDirectoryListing,
  RemoteDirectoryResult,
  WorkspaceLocation,
} from '../../shared/workspace/connections.js'
import { computed, shallowRef } from 'vue'
import { errorText } from '../i18n/errors.js'
import { electronApi } from '../ipc/electron-api.js'
import { setContainers } from './chat/state.js'
import { listRemoteDirs } from './use-connections.js'

type BrowserPathError = 'not_found' | 'not_dir' | 'permission'

export const pathErrorMessage = (
  reason: BrowserPathError | null,
  t: (key: string) => string,
): string => {
  switch (reason) {
    case 'not_found':
      return t('chat.wsl.pathMissing')
    case 'not_dir':
      return t('chat.wsl.pathNotDirectory')
    case 'permission':
      return t('chat.wsl.pathPermission')
    default:
      return ''
  }
}

export const attachRemoteLocation = async (
  containerId: string | undefined,
  location: WorkspaceLocation,
): Promise<{ kind: 'added' | 'opened'; container: ChatContainer }> => {
  if (!electronApi) {
    throw new Error('Electron API unavailable')
  }

  const kind = containerId ? 'added' : 'opened'
  const container = containerId
    ? await electronApi.chat.addContainerRootByLocation(containerId, location)
    : await electronApi.chat.addContainerByLocation({ kind: 'folder', ...location })

  setContainers(await electronApi.chat.containers())

  return { kind, container }
}

export const useFolderBrowser = (options: {
  /** Connection label used when a directory request reports the connection is unavailable. */
  nameOf: () => string
  canSubmitExtra?: () => boolean
  /** Runs after the container is stored and before the dialog emits the result. */
  beforeEmit?: (location: WorkspaceLocation) => Promise<void>
}) => {
  const { t } = useI18n()

  const ensuring = shallowRef(false)
  const connected = shallowRef(false)
  const loadingPath = shallowRef(false)
  const opening = shallowRef(false)
  const activeConnectionId = shallowRef('')
  const inputPath = shallowRef('')
  const listing = shallowRef<RemoteDirectoryListing | null>(null)
  const pathError = shallowRef<BrowserPathError | null>(null)
  const connectionError = shallowRef('')
  const submitError = shallowRef('')

  let connectGeneration = 0
  let fetchSequence = 0

  const pathErrorText = computed(() => pathErrorMessage(pathError.value, t))

  const canSubmit = computed(
    () =>
      connected.value &&
      !ensuring.value &&
      !loadingPath.value &&
      !opening.value &&
      inputPath.value.trim().length > 0 &&
      !connectionError.value &&
      (options.canSubmitExtra?.() ?? true),
  )

  const fetchPath = async (raw: string): Promise<boolean> => {
    const request = ++fetchSequence
    const current = activeConnectionId.value

    if (!current) {
      return false
    }

    loadingPath.value = true
    pathError.value = null
    submitError.value = ''
    listing.value = null

    const result = await listRemoteDirs({ connectionId: current, path: raw })

    if (request !== fetchSequence) {
      return false
    }

    loadingPath.value = false

    if (result.ok) {
      listing.value = result.listing
      inputPath.value = result.listing.path
      return true
    }

    const failure = result as Extract<RemoteDirectoryResult, { ok: false }>

    if (failure.reason === 'unavailable') {
      connected.value = false
      connectionError.value = t('chat.connection.cannotConnect', { name: options.nameOf() })
    } else {
      pathError.value = failure.reason
    }

    return false
  }

  const onPathInput = (value: string) => {
    inputPath.value = value
    pathError.value = null
    submitError.value = ''
  }

  const loadInput = async (raw: string): Promise<boolean> => {
    if (!connected.value || loadingPath.value || ensuring.value) {
      return false
    }

    return fetchPath(raw.trim())
  }

  const onPathCommit = () => {
    void loadInput(inputPath.value)
  }

  const navigate = async (target: string) => {
    if (!connected.value || loadingPath.value) {
      return
    }

    inputPath.value = target
    await fetchPath(target)
  }

  const beginConnection = () => {
    const generation = ++connectGeneration
    ++fetchSequence
    ensuring.value = true
    connected.value = false
    connectionError.value = ''
    pathError.value = null
    submitError.value = ''
    listing.value = null
    inputPath.value = ''
    return generation
  }

  const finishConnection = (generation: number) => {
    if (generation === connectGeneration) {
      ensuring.value = false
    }
  }

  const isCurrent = (generation: number) => generation === connectGeneration

  const cancelPending = () => {
    ++connectGeneration
    ++fetchSequence
  }

  const resetBrowser = () => {
    cancelPending()
    ensuring.value = false
    connected.value = false
    loadingPath.value = false
    opening.value = false
    activeConnectionId.value = ''
    inputPath.value = ''
    listing.value = null
    pathError.value = null
    connectionError.value = ''
    submitError.value = ''
  }

  const openAt = async (home: string, preferred?: string) => {
    connected.value = true
    const target = preferred?.trim() || home
    const loaded = await fetchPath(target)

    if (!loaded && target !== home && !connectionError.value) {
      await fetchPath(home)
    }
  }

  const submitToChat = async (
    containerId?: string,
  ): Promise<{ kind: 'added' | 'opened'; container: ChatContainer } | null> => {
    if (!canSubmit.value || opening.value || !electronApi) {
      return null
    }

    opening.value = true
    submitError.value = ''

    try {
      const current = listing.value
      const target = inputPath.value.trim()

      if (!current || current.path !== target) {
        const loaded = await loadInput(target)

        if (!loaded) {
          return null
        }
      }

      const targetListing = listing.value

      if (!targetListing) {
        return null
      }

      const location = { connectionId: targetListing.connectionId, path: targetListing.path }
      const attached = await attachRemoteLocation(containerId, location)
      await options.beforeEmit?.(location)
      return attached
    } catch (cause) {
      submitError.value = errorText(cause)
      return null
    } finally {
      opening.value = false
    }
  }

  return {
    ensuring,
    connected,
    loadingPath,
    opening,
    activeConnectionId,
    inputPath,
    listing,
    pathError,
    connectionError,
    submitError,
    pathErrorText,
    canSubmit,
    onPathInput,
    onPathCommit,
    navigate,
    beginConnection,
    finishConnection,
    isCurrent,
    cancelPending,
    resetBrowser,
    openAt,
    submitToChat,
  }
}
