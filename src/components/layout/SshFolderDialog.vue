<script setup lang="ts">
import type { ChatContainer } from '../../../shared/chat/chat.js'
import type {
  Connection,
  ConnectionOverview,
  RemoteDirectoryListing,
  RemoteDirectoryResult,
  SaveSshConnectionRequest,
  SshHostKeyInfo,
} from '../../../shared/workspace/connections.js'
import { computed, shallowRef, watch } from 'vue'
import ITablerArrowUp from '~icons/tabler/arrow-up'
import ITablerFolder from '~icons/tabler/folder'
import { setContainers } from '../../composables/chat/state.js'
import {
  connectionDisplayName,
  useConnectionDisplay,
} from '../../composables/use-connection-display.js'
import {
  connectionOverviews,
  ensureConnection,
  listRemoteDirs,
} from '../../composables/use-connections.js'
import { errorText } from '../../i18n/errors.js'
import { electronApi } from '../../ipc/electron-api.js'

type SshAuthKind = 'agent' | 'key' | 'password'
type SshConnection = Extract<Connection, { kind: 'ssh' }>

const props = defineProps<{
  modelValue: boolean
  containerId?: string
  connectionId?: string
}>()

const emit = defineEmits<{
  'update:modelValue': [value: boolean]
  opened: [container: ChatContainer]
  added: [container: ChatContainer]
}>()

const { t } = useI18n()
const { connectionProblemText } = useConnectionDisplay()

const lockedConnectionId = computed(() => props.connectionId?.trim() ?? '')
const locked = computed(() => Boolean(lockedConnectionId.value))

const visible = computed({
  get: () => props.modelValue,
  set: (value: boolean) => emit('update:modelValue', value),
})

const savedConnections = computed(() =>
  connectionOverviews.value.filter(
    (entry): entry is ConnectionOverview & { connection: SshConnection } =>
      entry.connection.kind === 'ssh',
  ),
)

const connectionOptions = computed(() => {
  const options = savedConnections.value.map((entry) => ({
    label: connectionDisplayName(entry.connection),
    value: entry.connection.id,
  }))

  if (!locked.value) {
    options.push({ label: t('chat.ssh.newConnection'), value: '' })
  }

  return options
})

const authOptions = computed(() => [
  { label: t('chat.ssh.authAgent'), value: 'agent' },
  { label: t('chat.ssh.authKey'), value: 'key' },
  { label: t('chat.ssh.authPassword'), value: 'password' },
])

const selectedId = shallowRef('')
const editing = shallowRef(true)
const formId = shallowRef('')
const editingAuthKind = shallowRef<SshAuthKind | null>(null)
const editingKeyPath = shallowRef('')

const host = shallowRef('')
const user = shallowRef('')
const port = shallowRef('22')
const authKind = shallowRef<SshAuthKind>('agent')
const keyPath = shallowRef('')
const passphrase = shallowRef('')
const password = shallowRef('')
const proxyCommand = shallowRef('')

const ensuring = shallowRef(false)
const connected = shallowRef(false)
const loadingPath = shallowRef(false)
const opening = shallowRef(false)
const activeConnectionId = shallowRef('')
const inputPath = shallowRef('')
const listing = shallowRef<RemoteDirectoryListing | null>(null)
const pathError = shallowRef<'not_found' | 'not_dir' | 'permission' | null>(null)
const connectionError = shallowRef('')
const submitError = shallowRef('')
const hostKeyPending = shallowRef(false)
const hostKeyInfo = shallowRef<SshHostKeyInfo | null>(null)
const hostKeyBusy = shallowRef(false)
const trustingHost = shallowRef(false)

let connectGeneration = 0
let fetchSequence = 0

const showFields = computed(() => editing.value)
const keepsPassword = computed(() => Boolean(formId.value && editingAuthKind.value === 'password'))
const keepsPassphrase = computed(() =>
  Boolean(
    formId.value &&
    editingAuthKind.value === 'key' &&
    editingKeyPath.value === keyPath.value.trim(),
  ),
)

const passwordPlaceholder = computed(() =>
  keepsPassword.value ? t('chat.ssh.passwordKeepPlaceholder') : t('chat.ssh.passwordPlaceholder'),
)
const passphrasePlaceholder = computed(() =>
  keepsPassphrase.value
    ? t('chat.ssh.passphraseKeepPlaceholder')
    : t('chat.ssh.keyPassphrasePlaceholder'),
)

const portNumber = computed(() => {
  const value = Number(port.value.trim())

  return Number.isInteger(value) ? value : NaN
})

const canConnect = computed(() => {
  if (ensuring.value) {
    return false
  }

  if (!host.value.trim() || !user.value.trim()) {
    return false
  }

  if (!Number.isInteger(portNumber.value) || portNumber.value < 1 || portNumber.value > 65535) {
    return false
  }

  if (authKind.value === 'key') {
    return keyPath.value.trim().length > 0
  }

  if (authKind.value === 'password') {
    return keepsPassword.value || password.value.length > 0
  }

  return true
})

const pathErrorText = computed(() => {
  switch (pathError.value) {
    case 'not_found':
      return t('chat.wsl.pathMissing')
    case 'not_dir':
      return t('chat.wsl.pathNotDirectory')
    case 'permission':
      return t('chat.wsl.pathPermission')
    default:
      return ''
  }
})

const canSubmit = computed(
  () =>
    connected.value &&
    !ensuring.value &&
    !loadingPath.value &&
    !opening.value &&
    inputPath.value.trim().length > 0 &&
    !connectionError.value,
)

const parentOf = (path: string): string | null => {
  if (path === '/') {
    return null
  }

  const normalized = path.replace(/\/+$/, '')
  const index = normalized.lastIndexOf('/')

  return index <= 0 ? '/' : normalized.slice(0, index)
}

const parentPath = computed(() => (listing.value ? parentOf(listing.value.path) : null))

const childPath = (parent: string, name: string) =>
  parent === '/' ? `/${name}` : `${parent}/${name}`

const resetDraft = () => {
  host.value = ''
  user.value = ''
  port.value = '22'
  authKind.value = 'agent'
  keyPath.value = ''
  passphrase.value = ''
  password.value = ''
  proxyCommand.value = ''
  formId.value = ''
  editingAuthKind.value = null
  editingKeyPath.value = ''
}

const clearConnectionErrors = () => {
  connectionError.value = ''
  submitError.value = ''
  pathError.value = null
  hostKeyPending.value = false
  hostKeyInfo.value = null
}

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
    connectionError.value = t('chat.connection.cannotConnect', { name: selectedLabel.value })
  } else {
    pathError.value = failure.reason
  }

  return false
}

const selectedLabel = computed(() => {
  const entry = savedConnections.value.find(
    (item) => item.connection.id === (formId.value || selectedId.value),
  )

  return entry
    ? connectionDisplayName(entry.connection)
    : host.value.trim() || activeConnectionId.value
})

const applyOverview = async (overview: ConnectionOverview, keepForm: boolean) => {
  activeConnectionId.value = overview.connection.id

  if (overview.state.state !== 'ready') {
    connected.value = false
    connectionError.value =
      connectionProblemText(overview.connection, overview.state) ||
      t('chat.connection.cannotConnect', { name: connectionDisplayName(overview.connection) })
    hostKeyPending.value =
      overview.state.state === 'unavailable' && overview.state.reason === 'host_key'

    if (!keepForm) {
      editing.value = false
    }

    return
  }

  connectionError.value = ''
  hostKeyPending.value = false
  hostKeyInfo.value = null
  editing.value = false
  connected.value = true
  const target = overview.state.home
  const loaded = await fetchPath(target)

  if (!loaded && target !== overview.state.home && !connectionError.value) {
    await fetchPath(overview.state.home)
  }
}

const connectSaved = async (id: string, keepForm = false) => {
  const generation = ++connectGeneration
  ++fetchSequence

  if (!keepForm) {
    editing.value = false
  }

  ensuring.value = true
  connected.value = false
  listing.value = null
  inputPath.value = ''
  connectionError.value = ''
  submitError.value = ''
  pathError.value = null
  hostKeyPending.value = false
  hostKeyInfo.value = null
  activeConnectionId.value = id

  try {
    const overview = await ensureConnection(id)

    if (generation !== connectGeneration) {
      return
    }

    if (!overview) {
      connectionError.value = t('chat.connection.cannotConnect', { name: selectedLabel.value })
      return
    }

    await applyOverview(overview, keepForm)
  } catch (cause) {
    if (generation === connectGeneration) {
      connectionError.value = errorText(cause)
    }
  } finally {
    if (generation === connectGeneration) {
      ensuring.value = false
    }
  }
}

const requestOf = (): SaveSshConnectionRequest => {
  const auth: SaveSshConnectionRequest['auth'] =
    authKind.value === 'agent'
      ? { kind: 'agent' }
      : authKind.value === 'key'
        ? {
            kind: 'key',
            keyPath: keyPath.value.trim(),
            ...(passphrase.value.length > 0 ? { passphrase: passphrase.value } : {}),
          }
        : {
            kind: 'password',
            ...(password.value.length > 0 ? { password: password.value } : {}),
          }

  return {
    ...(formId.value ? { id: formId.value } : {}),
    host: host.value.trim(),
    port: portNumber.value,
    user: user.value.trim(),
    auth,
    proxyCommand: proxyCommand.value.trim() || null,
  }
}

const saveAndConnect = async () => {
  if (!canConnect.value || ensuring.value || !electronApi) {
    return
  }

  connectionError.value = ''
  submitError.value = ''
  hostKeyPending.value = false
  hostKeyInfo.value = null

  try {
    const saved = await electronApi.connections.saveSsh(requestOf())

    formId.value = saved.connection.id
    selectedId.value = saved.connection.id
    await connectSaved(saved.connection.id, true)
  } catch (cause) {
    connectionError.value = errorText(cause)
  }
}

const loadHostKey = async () => {
  if (!activeConnectionId.value || hostKeyBusy.value || !electronApi) {
    return
  }

  hostKeyBusy.value = true

  try {
    hostKeyInfo.value = await electronApi.connections.sshHostKey(activeConnectionId.value)
  } catch (cause) {
    connectionError.value = errorText(cause)
  } finally {
    hostKeyBusy.value = false
  }
}

const trustHostKey = async () => {
  if (!activeConnectionId.value || trustingHost.value || !electronApi) {
    return
  }

  trustingHost.value = true

  try {
    await electronApi.connections.trustSshHost(activeConnectionId.value)
    hostKeyInfo.value = null
    hostKeyPending.value = false
    await connectSaved(activeConnectionId.value, !props.containerId && showFields.value)
  } catch (cause) {
    connectionError.value = errorText(cause)
  } finally {
    trustingHost.value = false
  }
}

const load = async () => {
  ++connectGeneration
  ++fetchSequence
  selectedId.value = ''
  editing.value = false
  formId.value = ''
  ensuring.value = false
  connected.value = false
  loadingPath.value = false
  opening.value = false
  activeConnectionId.value = ''
  inputPath.value = ''
  listing.value = null
  resetDraft()
  clearConnectionErrors()

  if (lockedConnectionId.value) {
    selectedId.value = lockedConnectionId.value
    await connectSaved(lockedConnectionId.value)
    return
  }

  const first = savedConnections.value[0]?.connection.id

  if (first) {
    selectedId.value = first
    await connectSaved(first)
    return
  }

  editing.value = true
}

watch(
  () => props.modelValue,
  (open) => {
    if (open) {
      void load()
      return
    }

    ++connectGeneration
    ++fetchSequence
  },
  { immediate: true },
)

const onSelectConnection = (value: unknown) => {
  if (typeof value !== 'string' || value === selectedId.value || ensuring.value) {
    return
  }

  selectedId.value = value
  formId.value = ''
  editing.value = value === ''
  connected.value = false
  listing.value = null
  inputPath.value = ''
  resetDraft()
  clearConnectionErrors()

  if (value === '') {
    editing.value = true
    return
  }

  editing.value = false
  void connectSaved(value)
}

const startEditSaved = () => {
  const entry = savedConnections.value.find((item) => item.connection.id === selectedId.value)

  if (!entry) {
    return
  }

  const connection = entry.connection

  resetDraft()
  formId.value = connection.id
  editingAuthKind.value = connection.auth.kind
  editingKeyPath.value = connection.auth.kind === 'key' ? connection.auth.keyPath : ''
  host.value = connection.host
  user.value = connection.user
  port.value = String(connection.port)
  authKind.value = connection.auth.kind
  keyPath.value = connection.auth.kind === 'key' ? connection.auth.keyPath : ''
  proxyCommand.value = connection.proxyCommand ?? ''
  editing.value = true
  connected.value = false
  listing.value = null
  inputPath.value = ''
  clearConnectionErrors()
  ++connectGeneration
  ++fetchSequence
}

const browseKey = async () => {
  if (!electronApi) {
    return
  }

  try {
    const path = await electronApi.connections.pickKey()

    if (path) {
      keyPath.value = path
    }
  } catch (cause) {
    connectionError.value = errorText(cause)
  }
}

const onAuthChange = (value: unknown) => {
  if (value === 'agent' || value === 'key' || value === 'password') {
    authKind.value = value
  }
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

const submit = async () => {
  if (!canSubmit.value || opening.value || !electronApi) {
    return
  }

  opening.value = true
  submitError.value = ''

  try {
    const current = listing.value
    const target = inputPath.value.trim()

    if (!current || current.path !== target) {
      const loaded = await loadInput(target)

      if (!loaded) {
        return
      }
    }

    const targetListing = listing.value

    if (!targetListing) {
      return
    }

    const location = { connectionId: targetListing.connectionId, path: targetListing.path }

    if (props.containerId) {
      const container = await electronApi.chat.addContainerRootByLocation(
        props.containerId,
        location,
      )
      setContainers(await electronApi.chat.containers())
      emit('added', container)
    } else {
      const container = await electronApi.chat.addContainerByLocation({
        kind: 'folder',
        ...location,
      })
      setContainers(await electronApi.chat.containers())
      emit('opened', container)
    }

    emit('update:modelValue', false)
  } catch (cause) {
    submitError.value = errorText(cause)
  } finally {
    opening.value = false
  }
}

const onPrimary = () => {
  if (showFields.value) {
    void saveAndConnect()
    return
  }

  if (connected.value) {
    void submit()
    return
  }

  if (selectedId.value) {
    void connectSaved(selectedId.value)
  }
}

const primaryLabel = computed(() => {
  if (showFields.value) {
    return t('chat.ssh.connect')
  }

  if (connected.value) {
    return props.containerId ? t('chat.wsl.add') : t('chat.wsl.open')
  }

  return t('chat.connection.retry')
})

const primaryLoading = computed(() =>
  connected.value ? opening.value : ensuring.value || trustingHost.value,
)

const primaryDisabled = computed(() => {
  if (showFields.value) {
    return !canConnect.value
  }

  if (connected.value) {
    return !canSubmit.value
  }

  return ensuring.value || trustingHost.value || !selectedId.value
})
</script>

<template>
  <PModal
    v-model="visible"
    width="560px"
    :heading="t('chat.ssh.title')"
    :aria-label="t('chat.ssh.title')"
  >
    <div class="flex flex-col gap-3">
      <div v-if="!locked" class="flex flex-col gap-1">
        <PLabel for="ssh-folder-connection">{{ t('chat.ssh.connection') }}</PLabel>

        <PSelect
          id="ssh-folder-connection"
          :aria-label="t('chat.ssh.connection')"
          :model-value="selectedId"
          :options="connectionOptions"
          :disabled="ensuring"
          @update:model-value="onSelectConnection"
        />
      </div>

      <PAlert v-if="connectionError || submitError" variant="error" size="sm">
        {{ connectionError || submitError }}
      </PAlert>

      <div v-if="hostKeyPending && !hostKeyInfo" class="flex">
        <PButton :loading="hostKeyBusy" @click="loadHostKey">
          {{ t('chat.ssh.hostKeyAction') }}
        </PButton>
      </div>

      <div
        v-if="hostKeyInfo"
        class="flex flex-col gap-2 rounded-lg border border-gray-alpha-300 p-3"
      >
        <PAlert variant="warning" size="sm">{{ t('chat.ssh.hostKeyHint') }}</PAlert>

        <div
          v-for="key in hostKeyInfo.keys"
          :key="key.publicKey"
          class="flex flex-col gap-0.5 text-xs"
        >
          <span class="text-foreground-secondary">{{ key.type }}</span>
          <code class="break-all font-mono">{{ key.fingerprint }}</code>
        </div>

        <div class="flex justify-end gap-2">
          <PButton @click="hostKeyInfo = null">{{ t('chat.cancel') }}</PButton>
          <PButton variant="primary" :loading="trustingHost" @click="trustHostKey">
            {{ t('chat.ssh.trustHostKey') }}
          </PButton>
        </div>
      </div>

      <div v-if="showFields" class="flex flex-col gap-2">
        <div class="grid grid-cols-3 gap-2">
          <div class="col-span-2 flex flex-col gap-1">
            <PLabel for="ssh-folder-host">{{ t('chat.ssh.host') }}</PLabel>

            <PInput
              id="ssh-folder-host"
              v-model="host"
              :aria-label="t('chat.ssh.host')"
              :placeholder="t('chat.ssh.hostPlaceholder')"
              :disabled="ensuring"
              clearable
            />
          </div>

          <div class="flex flex-col gap-1">
            <PLabel for="ssh-folder-port">{{ t('chat.ssh.port') }}</PLabel>

            <PInput
              id="ssh-folder-port"
              v-model="port"
              :aria-label="t('chat.ssh.port')"
              input-mode="numeric"
              :disabled="ensuring"
            />
          </div>
        </div>

        <div class="flex flex-col gap-1">
          <PLabel for="ssh-folder-user">{{ t('chat.ssh.user') }}</PLabel>

          <PInput
            id="ssh-folder-user"
            v-model="user"
            :aria-label="t('chat.ssh.user')"
            :disabled="ensuring"
            clearable
          />
        </div>

        <div class="flex flex-col gap-1">
          <PLabel for="ssh-folder-auth">{{ t('chat.ssh.auth') }}</PLabel>

          <PSelect
            id="ssh-folder-auth"
            :aria-label="t('chat.ssh.auth')"
            :model-value="authKind"
            :options="authOptions"
            :disabled="ensuring"
            @update:model-value="onAuthChange"
          />
        </div>

        <div v-if="authKind === 'key'" class="flex flex-col gap-2">
          <div class="flex flex-col gap-1">
            <PLabel for="ssh-folder-key">{{ t('chat.ssh.keyPath') }}</PLabel>

            <div class="flex gap-2">
              <PInput
                id="ssh-folder-key"
                v-model="keyPath"
                class="flex-1"
                :aria-label="t('chat.ssh.keyPath')"
                :placeholder="t('chat.ssh.keyPathPlaceholder')"
                :disabled="ensuring"
                clearable
              />

              <PButton :disabled="ensuring" @click="browseKey">
                {{ t('chat.ssh.browse') }}
              </PButton>
            </div>
          </div>

          <div class="flex flex-col gap-1">
            <PLabel for="ssh-folder-passphrase">{{ t('chat.ssh.keyPassphrase') }}</PLabel>

            <PInput
              id="ssh-folder-passphrase"
              v-model="passphrase"
              password
              :aria-label="t('chat.ssh.keyPassphrase')"
              :placeholder="passphrasePlaceholder"
              :disabled="ensuring"
            />
          </div>
        </div>

        <div v-if="authKind === 'password'" class="flex flex-col gap-1">
          <PLabel for="ssh-folder-password">{{ t('chat.ssh.password') }}</PLabel>

          <PInput
            id="ssh-folder-password"
            v-model="password"
            password
            :aria-label="t('chat.ssh.password')"
            :placeholder="passwordPlaceholder"
            :disabled="ensuring"
          />
        </div>

        <div class="flex flex-col gap-1">
          <PLabel for="ssh-folder-proxy">{{ t('chat.ssh.proxyCommand') }}</PLabel>

          <PInput
            id="ssh-folder-proxy"
            v-model="proxyCommand"
            :aria-label="t('chat.ssh.proxyCommand')"
            :placeholder="t('chat.ssh.proxyPlaceholder')"
            :disabled="ensuring"
            clearable
          />
        </div>
      </div>

      <template v-else>
        <div v-if="connected" class="flex flex-col gap-2">
          <div class="flex flex-col gap-1">
            <PLabel for="ssh-folder-path">{{ t('chat.wsl.path') }}</PLabel>

            <PInput
              id="ssh-folder-path"
              :aria-label="t('chat.wsl.path')"
              :model-value="inputPath"
              :invalid="Boolean(pathErrorText)"
              :disabled="!connected || ensuring"
              clearable
              :placeholder="t('chat.wsl.pathPlaceholder')"
              @update:model-value="onPathInput"
              @keydown.enter="onPathCommit"
            />

            <PAlert v-if="pathErrorText" variant="error" size="sm">{{ pathErrorText }}</PAlert>
          </div>

          <div class="h-52 overflow-y-auto rounded-lg border bg-background-100">
            <div v-if="loadingPath" class="flex h-full items-center justify-center">
              <PSpinner />
            </div>

            <div v-else-if="listing" class="flex flex-col p-1">
              <button
                v-if="parentPath"
                type="button"
                class="flex items-center gap-2 rounded px-2 py-1 text-start text-xs text-foreground-secondary hover:bg-gray-alpha-200"
                :title="t('chat.wsl.parent')"
                :aria-label="t('chat.wsl.parent')"
                @click="void navigate(parentPath)"
              >
                <ITablerArrowUp class="size-3.5 shrink-0" />
                <span>..</span>
              </button>

              <button
                v-for="name in listing.entries"
                :key="name"
                type="button"
                class="flex items-center gap-2 rounded px-2 py-1 text-start hover:bg-gray-alpha-200"
                :title="name"
                @click="void navigate(childPath(listing.path, name))"
              >
                <ITablerFolder class="size-3.5 shrink-0 text-foreground-secondary" />
                <span class="min-w-0 truncate text-xs">{{ name }}</span>
              </button>
            </div>
          </div>
        </div>

        <div v-else-if="ensuring" class="flex justify-center py-8">
          <PSpinner />
        </div>

        <div v-else-if="!locked && selectedId" class="flex">
          <PButton :disabled="ensuring" @click="startEditSaved">
            {{ t('chat.ssh.editConnection') }}
          </PButton>
        </div>
      </template>
    </div>

    <template #footer>
      <PButton :disabled="opening || trustingHost" @click="visible = false">
        {{ t('chat.cancel') }}
      </PButton>

      <PButton
        v-if="showFields || connected || selectedId"
        variant="primary"
        :loading="primaryLoading"
        :disabled="primaryDisabled"
        @click="onPrimary"
      >
        {{ primaryLabel }}
      </PButton>
    </template>
  </PModal>
</template>
