<script setup lang="ts">
import type { ChatContainer } from '../../../shared/chat/chat.js'
import type {
  CodespaceListing,
  CodespaceSummary,
  ConnectionOverview,
} from '../../../shared/workspace/connections.js'
import { computed, shallowRef, watch } from 'vue'
import { setContainers } from '../../composables/chat/state.js'
import {
  connectionDisplayName,
  useConnectionDisplay,
} from '../../composables/use-connection-display.js'
import {
  connectionOverviewOf,
  ensureConnection,
  listRemoteDirs,
} from '../../composables/use-connections.js'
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
const targetFolder = shallowRef('')
const folderLoading = shallowRef(false)
const ensuring = shallowRef(false)
const opening = shallowRef(false)
const connectionError = shallowRef('')
const submitError = shallowRef('')
const targetPathError = shallowRef<'not_found' | 'not_dir' | 'permission' | null>(null)

let generation = 0
let folderSequence = 0
let targetFolderTouched = false

const selectedSummary = computed(() =>
  codespaces.value.find((entry) => entry.name === selectedName.value),
)

const selectedLabel = computed(() => {
  if (locked.value) {
    const overview = connectionOverviewOf(lockedConnectionId.value)

    return overview ? connectionDisplayName(overview.connection) : lockedConnectionId.value
  }

  return selectedSummary.value?.displayName || selectedSummary.value?.name || selectedName.value
})

const codespaceOptions = computed(() =>
  codespaces.value.map((entry) => ({
    label: entry.displayName || entry.name,
    value: entry.name,
  })),
)

const showEmpty = computed(
  () =>
    !locked.value &&
    !loadingList.value &&
    (listingStatus.value !== 'ok' || codespaces.value.length === 0),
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

const targetPathErrorText = computed(() => {
  switch (targetPathError.value) {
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

const alertText = computed(
  () => connectionError.value || submitError.value || targetPathErrorText.value,
)

const canOpen = computed(
  () =>
    Boolean(selectedName.value) &&
    !folderLoading.value &&
    !ensuring.value &&
    !opening.value &&
    targetFolder.value.trim().length > 0,
)

const fallbackFolderOf = (summary: CodespaceSummary | undefined) => {
  const repo = summary?.repository.split('/').filter(Boolean).pop()

  return repo ? `/workspaces/${repo}` : ''
}

const clearErrors = () => {
  connectionError.value = ''
  submitError.value = ''
  targetPathError.value = null
}

const resolveFolder = async (token: number, name: string, fallback: string) => {
  const request = ++folderSequence

  targetFolder.value = fallback
  targetFolderTouched = false
  folderLoading.value = true

  try {
    const folder = (await electronApi?.connections.codespaceFolder(name)) ?? ''

    if (token === generation && request === folderSequence && !targetFolderTouched && folder) {
      targetFolder.value = folder
    }
  } catch {
    // Keep the repository-based fallback when the workspace folder cannot be read up front
  } finally {
    if (token === generation && request === folderSequence) {
      folderLoading.value = false
    }
  }
}

const applySelection = async (summary: CodespaceSummary, token: number) => {
  selectedName.value = summary.name
  clearErrors()
  await resolveFolder(token, summary.name, fallbackFolderOf(summary))
}

const onSelectCodespace = (value: unknown) => {
  if (
    typeof value !== 'string' ||
    value === selectedName.value ||
    ensuring.value ||
    opening.value
  ) {
    return
  }

  const summary = codespaces.value.find((entry) => entry.name === value)

  if (summary) {
    const token = ++generation
    void applySelection(summary, token)
  }
}

const onTargetInput = (value: unknown) => {
  if (typeof value !== 'string') {
    return
  }

  targetFolderTouched = true
  targetFolder.value = value
  targetPathError.value = null
  submitError.value = ''
}

const load = async () => {
  const token = ++generation
  ++folderSequence
  loadingList.value = false
  listingStatus.value = 'loading'
  codespaces.value = []
  selectedName.value = ''
  targetFolder.value = ''
  folderLoading.value = false
  ensuring.value = false
  opening.value = false
  targetFolderTouched = false
  clearErrors()

  if (locked.value) {
    const overview = connectionOverviewOf(lockedConnectionId.value)
    const connection = overview?.connection

    if (!connection || connection.kind !== 'codespace') {
      connectionError.value = t('chat.connection.cannotConnect', {
        name: lockedConnectionId.value,
      })
      return
    }

    selectedName.value = connection.codespace
    await resolveFolder(token, connection.codespace, '')
    return
  }

  loadingList.value = true

  try {
    const result = await electronApi?.connections.codespaces()

    if (token !== generation) {
      return
    }

    listingStatus.value = result?.status ?? 'failed'
    codespaces.value = result?.codespaces ?? []
  } catch {
    if (token === generation) {
      listingStatus.value = 'failed'
      codespaces.value = []
    }
  } finally {
    if (token === generation) {
      loadingList.value = false
    }
  }

  const first = codespaces.value[0]

  if (token === generation && listingStatus.value === 'ok' && first) {
    await applySelection(first, token)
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

const connectTarget = async (): Promise<ConnectionOverview | undefined> => {
  if (locked.value) {
    return ensureConnection(lockedConnectionId.value)
  }

  const summary = selectedSummary.value

  if (!summary) {
    return undefined
  }

  return electronApi?.connections.ensureCodespace({
    codespace: summary.name,
    displayName: summary.displayName || summary.name,
  })
}

const isStoppedCodespace = (overview: ConnectionOverview) =>
  overview.connection.kind === 'codespace' &&
  overview.state.state === 'unavailable' &&
  overview.state.reason === 'codespace_stopped'

const applyUnavailable = (overview: ConnectionOverview) => {
  if (overview.state.state === 'ready') {
    connectionError.value = ''
    return
  }

  if (isStoppedCodespace(overview)) {
    connectionError.value = ''
    return
  }

  connectionError.value =
    connectionProblemText(overview.connection, overview.state) ||
    t('chat.connection.cannotConnect', { name: connectionDisplayName(overview.connection) })
}

const openTarget = async () => {
  if (!canOpen.value || !electronApi) {
    return
  }

  opening.value = true
  ensuring.value = true
  clearErrors()

  try {
    let overview = await connectTarget()

    if (!overview) {
      connectionError.value = t('chat.connection.cannotConnect', { name: selectedLabel.value })
      return
    }

    const name = connectionDisplayName(overview.connection)

    if (isStoppedCodespace(overview)) {
      await electronApi.connections.startCodespace(overview.connection.id)
      overview = await ensureConnection(overview.connection.id)

      if (!overview) {
        connectionError.value = t('chat.connection.cannotConnect', { name })
        return
      }
    }

    applyUnavailable(overview)

    if (overview.state.state !== 'ready') {
      return
    }

    const folder = await listRemoteDirs({
      connectionId: overview.connection.id,
      path: targetFolder.value.trim(),
    })

    if (!folder.ok) {
      if (folder.reason === 'unavailable') {
        connectionError.value = t('chat.connection.cannotConnect', { name })
      } else {
        targetPathError.value = folder.reason
      }

      return
    }

    const location = { connectionId: overview.connection.id, path: folder.listing.path }
    const container = props.containerId
      ? await electronApi.chat.addContainerRootByLocation(props.containerId, location)
      : await electronApi.chat.addContainerByLocation({ kind: 'folder', ...location })

    setContainers(await electronApi.chat.containers())

    if (props.containerId) {
      emit('added', container)
    } else {
      emit('opened', container)
    }

    emit('update:modelValue', false)
  } catch (cause) {
    submitError.value = errorText(cause)
  } finally {
    ensuring.value = false
    opening.value = false
  }
}
</script>

<template>
  <PModal
    v-model="visible"
    width="520px"
    content-class="h-32!"
    :heading="t('chat.codespace.title')"
    :aria-label="t('chat.codespace.title')"
    :close-on-outside-click="false"
  >
    <div v-if="loadingList" class="flex items-center justify-center py-8">
      <PSpinner />
    </div>

    <div v-else-if="showEmpty" class="flex flex-col justify-center py-6">
      <PEmpty :heading="emptyHeading">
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
    </div>

    <div v-else class="flex flex-col gap-2">
      <div v-if="!locked" class="flex flex-col gap-1">
        <PLabel for="codespace-folder-target">{{ t('chat.codespace.codespace') }}</PLabel>

        <PSelect
          id="codespace-folder-target"
          :aria-label="t('chat.codespace.codespace')"
          :model-value="selectedName"
          :options="codespaceOptions"
          :disabled="opening"
          @update:model-value="onSelectCodespace"
        />
      </div>

      <PAlert v-if="alertText" variant="error" size="sm">
        {{ alertText }}
      </PAlert>

      <div class="flex flex-col gap-1">
        <PLabel for="codespace-folder-path">{{ t('chat.wsl.path') }}</PLabel>

        <PInput
          id="codespace-folder-path"
          :model-value="targetFolder"
          :aria-label="t('chat.wsl.path')"
          :placeholder="t('chat.wsl.pathPlaceholder')"
          :disabled="folderLoading || opening || ensuring"
          clearable
          @update:model-value="onTargetInput"
        />
      </div>
    </div>

    <template #footer>
      <PButton :disabled="opening" @click="visible = false">
        {{ t('chat.cancel') }}
      </PButton>

      <PButton
        v-if="!showEmpty && !loadingList"
        variant="primary"
        :loading="opening"
        :disabled="!canOpen"
        @click="openTarget"
      >
        {{ containerId ? t('chat.wsl.add') : t('chat.wsl.open') }}
      </PButton>
    </template>
  </PModal>
</template>
