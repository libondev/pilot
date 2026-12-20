<script setup lang="ts">
import type { ChatContainer } from '../../../shared/chat/chat.js'
import type {
  RemoteDirectoryListing,
  RemoteDirectoryResult,
  WslDistroListing,
} from '../../../shared/workspace/connections.js'
import type { ConnectionOverview } from '../../../shared/workspace/connections.js'
import { computed, shallowRef, watch } from 'vue'
import ITablerArrowUp from '~icons/tabler/arrow-up'
import ITablerFolder from '~icons/tabler/folder'
import { setContainers } from '../../composables/chat/state.js'
import { appSettings, setSetting } from '../../composables/use-app-settings.js'
import { useConnectionDisplay } from '../../composables/use-connection-display.js'
import {
  ensureWslConnection,
  listRemoteDirs,
  loadWslDistros,
} from '../../composables/use-connections.js'
import { errorText } from '../../i18n/errors.js'
import { electronApi } from '../../ipc/electron-api.js'

const props = defineProps<{
  modelValue: boolean
  /** When adding a folder to an existing WSL workspace, its container id. */
  containerId?: string
  /** Distro the add-root dialog is locked to. */
  distro?: string
}>()

const emit = defineEmits<{
  'update:modelValue': [value: boolean]
  opened: [container: ChatContainer]
  added: [container: ChatContainer]
}>()

const { t } = useI18n()
const { connectionProblemText } = useConnectionDisplay()

const lockedDistro = computed(() => props.distro?.trim() ?? '')

const visible = computed({
  get: () => props.modelValue,
  set: (value: boolean) => emit('update:modelValue', value),
})

const available = shallowRef<boolean | null>(null)
const distros = shallowRef<string[]>([])
const busyDistros = shallowRef(false)
const ensuring = shallowRef(false)
const connected = shallowRef(false)
const loadingPath = shallowRef(false)
const opening = shallowRef(false)
const selectedDistro = shallowRef('')
const connectionId = shallowRef('')
const inputPath = shallowRef('')
const listing = shallowRef<RemoteDirectoryListing | null>(null)
const pathError = shallowRef<'not_found' | 'not_dir' | 'permission' | null>(null)
const connectionError = shallowRef('')
const submitError = shallowRef('')

let connectGeneration = 0
let fetchSequence = 0

const distroOptions = computed(() => {
  const names = distros.value.length
    ? distros.value
    : selectedDistro.value
      ? [selectedDistro.value]
      : []

  return names.map((name) => ({ label: name, value: name }))
})

const showEmpty = computed(
  () =>
    !lockedDistro.value &&
    !busyDistros.value &&
    (available.value === false || (available.value === true && distros.value.length === 0)),
)

const showLoading = computed(
  () => !lockedDistro.value && (busyDistros.value || available.value === null),
)

const showForm = computed(
  () =>
    Boolean(lockedDistro.value) ||
    (!busyDistros.value && available.value === true && distros.value.length > 0),
)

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

const alertText = computed(() => submitError.value || connectionError.value || pathErrorText.value)

const canSubmit = computed(
  () =>
    connected.value &&
    Boolean(selectedDistro.value) &&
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

const alertOf = (result: Extract<RemoteDirectoryResult, { ok: false }>) => {
  if (result.reason === 'unavailable') {
    connected.value = false
    connectionError.value = t('chat.connection.cannotConnect', {
      name: selectedDistro.value,
    })
    return
  }

  pathError.value = result.reason
}

const fetchPath = async (raw: string): Promise<boolean> => {
  const request = ++fetchSequence
  const currentConnection = connectionId.value

  if (!currentConnection) {
    return false
  }

  loadingPath.value = true
  pathError.value = null
  submitError.value = ''
  listing.value = null

  const result = await listRemoteDirs({ connectionId: currentConnection, path: raw })

  if (request !== fetchSequence) {
    return false
  }

  loadingPath.value = false

  if (result.ok) {
    listing.value = result.listing
    inputPath.value = result.listing.path
    return true
  }

  alertOf(result as Extract<RemoteDirectoryResult, { ok: false }>)

  return false
}

const applyOverview = async (
  overview: ConnectionOverview | undefined,
  distro: string,
  preferred?: string,
) => {
  if (!overview) {
    connectionError.value = t('chat.connection.cannotConnect', { name: distro })
    return
  }

  connectionId.value = overview.connection.id

  if (overview.state.state !== 'ready') {
    connectionError.value =
      connectionProblemText(overview.connection, overview.state) ||
      t('chat.connection.cannotConnect', { name: distro })
    return
  }

  connected.value = true
  const homePath = overview.state.home
  const target = preferred?.trim() || homePath
  const loaded = await fetchPath(target)

  if (!loaded && target !== homePath && !connectionError.value) {
    await fetchPath(homePath)
  }
}

const connectDistro = async (distro: string, preferred?: string) => {
  const generation = ++connectGeneration
  ++fetchSequence

  ensuring.value = true
  connected.value = false
  connectionError.value = ''
  pathError.value = null
  submitError.value = ''
  listing.value = null
  inputPath.value = ''

  try {
    const overview = await ensureWslConnection(distro)

    if (generation !== connectGeneration) {
      return
    }

    await applyOverview(overview, distro, preferred)
  } catch {
    if (generation !== connectGeneration) {
      return
    }

    connectionError.value = t('chat.connection.cannotConnect', { name: distro })
  } finally {
    if (generation === connectGeneration) {
      ensuring.value = false
    }
  }
}

const applyDistros = async (result: WslDistroListing) => {
  available.value = result.available
  distros.value = result.distros

  if (!result.available || !result.distros.length) {
    return
  }

  const remembered = appSettings.value.wslDistro
  const initial = result.distros.includes(remembered) ? remembered : result.distros[0]!
  selectedDistro.value = initial
  await connectDistro(initial, initial === remembered ? appSettings.value.wslPath : '')
}

const load = async () => {
  available.value = null
  distros.value = []
  selectedDistro.value = ''
  connectionId.value = ''
  inputPath.value = ''
  listing.value = null
  pathError.value = null
  connectionError.value = ''
  submitError.value = ''
  connected.value = false
  ensuring.value = false
  loadingPath.value = false
  opening.value = false
  ++connectGeneration
  ++fetchSequence

  if (lockedDistro.value) {
    selectedDistro.value = lockedDistro.value
    await connectDistro(
      lockedDistro.value,
      appSettings.value.wslDistro === lockedDistro.value ? appSettings.value.wslPath : '',
    )
    return
  }

  busyDistros.value = true

  try {
    await applyDistros(await loadWslDistros(true))
  } finally {
    busyDistros.value = false
  }
}

watch(
  () => props.modelValue,
  (open) => {
    if (open) {
      void load()
    }
  },
  { immediate: true },
)

const onDistroChange = (value: unknown) => {
  if (typeof value !== 'string' || !value || value === selectedDistro.value) {
    return
  }

  selectedDistro.value = value
  void connectDistro(value, appSettings.value.wslDistro === value ? appSettings.value.wslPath : '')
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

const remember = async (distro: string, path: string) => {
  await setSetting('wslDistro', distro)
  await setSetting('wslPath', path)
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

    const location = {
      connectionId: targetListing.connectionId,
      path: targetListing.path,
    }

    if (props.containerId) {
      const container = await electronApi.chat.addContainerRootByLocation(
        props.containerId,
        location,
      )
      setContainers(await electronApi.chat.containers())
      await remember(selectedDistro.value, targetListing.path)
      emit('added', container)
    } else {
      const container = await electronApi.chat.addContainerByLocation({
        kind: 'folder',
        ...location,
      })
      setContainers(await electronApi.chat.containers())
      await remember(selectedDistro.value, targetListing.path)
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
    :heading="t('chat.wsl.title')"
    :aria-label="t('chat.wsl.title')"
  >
    <div v-if="showLoading" class="flex justify-center py-8">
      <PSpinner />
    </div>

    <PEmpty v-else-if="showEmpty" :heading="t('chat.wsl.noDistros')">
      <div class="flex items-center justify-center gap-1 pt-2">
        <code class="rounded border bg-background-200 px-2 py-1 font-mono text-xs">
          wsl --install
        </code>

        <PCopyButton
          icon
          size="xs"
          variant="ghost"
          content="wsl --install"
          :title="t('chat.wsl.copyCommand')"
          :aria-label="t('chat.wsl.copyCommand')"
        />
      </div>
    </PEmpty>

    <div v-else-if="showForm" class="flex flex-col gap-2">
      <div class="flex flex-col gap-1">
        <PLabel for="wsl-folder-distro">{{ t('chat.wsl.distro') }}</PLabel>

        <PSelect
          id="wsl-folder-distro"
          :aria-label="t('chat.wsl.distro')"
          :model-value="selectedDistro"
          :options="distroOptions"
          :placeholder="t('chat.wsl.selectDistro')"
          :disabled="Boolean(lockedDistro) || busyDistros || ensuring"
          @update:model-value="onDistroChange"
        />
      </div>

      <div class="flex flex-col gap-1">
        <PLabel for="wsl-folder-path">{{ t('chat.wsl.path') }}</PLabel>

        <PInput
          id="wsl-folder-path"
          :aria-label="t('chat.wsl.path')"
          :model-value="inputPath"
          :invalid="Boolean(alertText)"
          :disabled="!connected || ensuring"
          clearable
          :placeholder="t('chat.wsl.pathPlaceholder')"
          @update:model-value="onPathInput"
          @keydown.enter="onPathCommit"
        />

        <PAlert v-if="alertText" variant="error" size="sm">{{ alertText }}</PAlert>
      </div>

      <div
        v-if="connected || ensuring"
        class="h-52 overflow-y-auto rounded-lg border bg-background-100"
      >
        <div v-if="ensuring || loadingPath" class="flex h-full items-center justify-center">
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

    <template #footer>
      <PButton :disabled="opening" @click="visible = false">
        {{ t('chat.cancel') }}
      </PButton>

      <PButton
        v-if="showForm"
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
