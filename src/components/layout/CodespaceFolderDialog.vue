<script setup lang="ts">
import type { ChatContainer } from '../../../shared/chat/chat.js'
import type {
  CodespaceListing,
  CodespaceSummary,
  ConnectionOverview,
  RemoteDirectoryListing,
  RemoteDirectoryResult,
} from '../../../shared/workspace/connections.js'
import { computed, shallowRef, watch } from 'vue'
import ITablerArrowUp from '~icons/tabler/arrow-up'
import ITablerFolder from '~icons/tabler/folder'
import { setContainers } from '../../composables/chat/state.js'
import {
  connectionDisplayName,
  useConnectionDisplay,
} from '../../composables/use-connection-display.js'
import { connectionOverviewOf, ensureConnection } from '../../composables/use-connections.js'
import { errorText } from '../../i18n/errors.js'
import { electronApi } from '../../ipc/electron-api.js'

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

const loadingList = shallowRef(false)
const listingStatus = shallowRef<CodespaceListing['status'] | 'loading'>('loading')
const codespaces = shallowRef<CodespaceSummary[]>([])
const selectedName = shallowRef('')
const ensuring = shallowRef(false)
const connected = shallowRef(false)
const loadingPath = shallowRef(false)
const opening = shallowRef(false)
const starting = shallowRef(false)
const activeConnectionId = shallowRef('')
const inputPath = shallowRef('')
const listing = shallowRef<RemoteDirectoryListing | null>(null)
const pathError = shallowRef<'not_found' | 'not_dir' | 'permission' | null>(null)
const connectionError = shallowRef('')
const submitError = shallowRef('')
const connectionStopped = shallowRef(false)

let connectGeneration = 0
let fetchSequence = 0

const selectedSummary = computed(() =>
  codespaces.value.find((entry) => entry.name === selectedName.value),
)

const selectedLabel = computed(() => {
  const active = activeConnectionId.value
    ? connectionOverviewOf(activeConnectionId.value)
    : undefined
  const summary = selectedSummary.value

  return (
    (active ? connectionDisplayName(active.connection) : undefined) ??
    summary?.displayName ??
    summary?.name ??
    selectedName.value
  )
})

const codespaceOptions = computed(() =>
  codespaces.value.map((entry) => ({
    label: entry.displayName || entry.name,
    value: entry.name,
  })),
)

const showEmpty = computed(
  () => !loadingList.value && (listingStatus.value !== 'ok' || codespaces.value.length === 0),
)

const emptyHeading = computed(() => {
  switch (listingStatus.value) {
    case 'not_installed':
      return t('chat.codespace.noGh')
    case 'auth_failed':
      return t('chat.codespace.notAuthed')
    case 'failed':
      return t('chat.codespace.listFailed')
    default:
      return t('chat.codespace.noCodespaces')
  }
})

const showAuthCommand = computed(() => listingStatus.value === 'auth_failed')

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

  const result = await listRemoteDirsWrapper({ connectionId: current, path: raw })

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

const listRemoteDirsWrapper = async (location: { connectionId: string; path: string }) => {
  if (!electronApi) {
    return { ok: false, reason: 'unavailable' } as const
  }

  try {
    return await electronApi.connections.listDirs(location)
  } catch {
    return { ok: false, reason: 'unavailable' } as const
  }
}

const applyOverview = async (overview: ConnectionOverview, summary?: CodespaceSummary) => {
  activeConnectionId.value = overview.connection.id

  if (overview.state.state !== 'ready') {
    connected.value = false
    connectionStopped.value =
      overview.state.state === 'unavailable' && overview.state.reason === 'codespace_stopped'
    connectionError.value =
      connectionProblemText(overview.connection, overview.state) ||
      t('chat.connection.cannotConnect', { name: connectionDisplayName(overview.connection) })
    return
  }

  connectionError.value = ''
  connectionStopped.value = false
  connected.value = true
  const home = overview.state.home
  const repo = summary?.repository.split('/').filter(Boolean).pop()
  const preferred = repo ? `/workspaces/${repo}` : home
  const loaded = await fetchPath(preferred)

  if (!loaded && preferred !== home && !connectionError.value) {
    await fetchPath(home)
  }
}

const connectSummary = async (summary: CodespaceSummary) => {
  const generation = ++connectGeneration
  ++fetchSequence
  selectedName.value = summary.name
  ensuring.value = true
  connected.value = false
  listing.value = null
  inputPath.value = ''
  connectionError.value = ''
  submitError.value = ''
  pathError.value = null
  connectionStopped.value = false
  activeConnectionId.value = ''

  try {
    const overview = await electronApi?.connections.ensureCodespace({
      codespace: summary.name,
      displayName: summary.displayName || summary.name,
    })

    if (generation !== connectGeneration) {
      return
    }

    if (!overview) {
      connectionError.value = t('chat.connection.cannotConnect', {
        name: summary.displayName || summary.name,
      })
      return
    }

    await applyOverview(overview, summary)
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

const connectExisting = async (id: string) => {
  const generation = ++connectGeneration
  ++fetchSequence
  ensuring.value = true
  connected.value = false
  listing.value = null
  inputPath.value = ''
  connectionError.value = ''
  submitError.value = ''
  pathError.value = null
  connectionStopped.value = false
  activeConnectionId.value = id

  try {
    const overview = await ensureConnection(id)

    if (generation !== connectGeneration) {
      return
    }

    if (!overview) {
      connectionError.value = t('chat.connection.cannotConnect', { name: id })
      return
    }

    await applyOverview(overview)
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

const load = async () => {
  ++connectGeneration
  ++fetchSequence
  loadingList.value = false
  listingStatus.value = 'loading'
  codespaces.value = []
  selectedName.value = ''
  ensuring.value = false
  connected.value = false
  loadingPath.value = false
  opening.value = false
  starting.value = false
  activeConnectionId.value = ''
  inputPath.value = ''
  listing.value = null
  pathError.value = null
  connectionError.value = ''
  submitError.value = ''
  connectionStopped.value = false

  if (lockedConnectionId.value) {
    await connectExisting(lockedConnectionId.value)
    return
  }

  loadingList.value = true
  const generation = ++connectGeneration

  try {
    const result = await electronApi?.connections.codespaces()

    if (generation !== connectGeneration) {
      return
    }

    listingStatus.value = result?.status ?? 'failed'
    codespaces.value = result?.codespaces ?? []
  } catch {
    if (generation === connectGeneration) {
      listingStatus.value = 'failed'
      codespaces.value = []
    }
  } finally {
    if (generation === connectGeneration) {
      loadingList.value = false
    }
  }

  const first = codespaces.value[0]

  if (listingStatus.value === 'ok' && first) {
    await connectSummary(first)
  }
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

const onSelectCodespace = (value: unknown) => {
  if (typeof value !== 'string' || value === selectedName.value || ensuring.value) {
    return
  }

  const summary = codespaces.value.find((entry) => entry.name === value)

  if (summary) {
    void connectSummary(summary)
  }
}

const startActiveCodespace = async () => {
  if (!activeConnectionId.value || starting.value || !electronApi) {
    return
  }

  starting.value = true
  connectionError.value = ''

  try {
    await electronApi.connections.startCodespace(activeConnectionId.value)
    const overview = await ensureConnection(activeConnectionId.value)

    if (overview) {
      await applyOverview(overview, selectedSummary.value)
    }
  } catch (cause) {
    connectionError.value = errorText(cause)
  } finally {
    starting.value = false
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
</script>

<template>
  <PModal
    v-model="visible"
    width="520px"
    :heading="t('chat.codespace.title')"
    :aria-label="t('chat.codespace.title')"
  >
    <div v-if="loadingList" class="flex justify-center py-8">
      <PSpinner />
    </div>

    <PEmpty v-else-if="showEmpty" :heading="emptyHeading">
      <div v-if="showAuthCommand" class="flex items-center justify-center gap-1 pt-2">
        <code class="rounded border bg-background-200 px-2 py-1 font-mono text-xs">
          gh auth refresh -s codespace
        </code>

        <PCopyButton
          icon
          size="xs"
          variant="ghost"
          content="gh auth refresh -s codespace"
          :title="t('chat.wsl.copyCommand')"
          :aria-label="t('chat.wsl.copyCommand')"
        />
      </div>
    </PEmpty>

    <div v-else class="flex flex-col gap-2">
      <div v-if="!locked" class="flex flex-col gap-1">
        <PLabel for="codespace-folder-target">{{ t('chat.codespace.codespace') }}</PLabel>

        <PSelect
          id="codespace-folder-target"
          :aria-label="t('chat.codespace.codespace')"
          :model-value="selectedName"
          :options="codespaceOptions"
          :disabled="ensuring || starting"
          @update:model-value="onSelectCodespace"
        />
      </div>

      <PAlert v-if="connectionError || submitError" variant="error" size="sm">
        {{ connectionError || submitError }}
      </PAlert>

      <div v-if="connectionStopped" class="flex">
        <PButton :loading="starting" :disabled="starting" @click="startActiveCodespace">
          {{ t('chat.codespace.start') }}
        </PButton>
      </div>

      <template v-if="connected">
        <div class="flex flex-col gap-1">
          <PLabel for="codespace-folder-path">{{ t('chat.wsl.path') }}</PLabel>

          <PInput
            id="codespace-folder-path"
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
      </template>

      <div v-else-if="ensuring" class="flex justify-center py-8">
        <PSpinner />
      </div>
    </div>

    <template #footer>
      <PButton :disabled="opening || starting" @click="visible = false">
        {{ t('chat.cancel') }}
      </PButton>

      <PButton
        v-if="!showEmpty && !loadingList"
        variant="primary"
        :loading="opening"
        :disabled="!canSubmit"
        @click="submit"
      >
        {{ containerId ? t('chat.wsl.add') : t('chat.wsl.open') }}
      </PButton>
    </template>
  </PModal>
</template>
