<script setup lang="ts">
import type { ChatContainer } from '../../../shared/chat/chat.js'
import type { ConnectionOverview, WslDistroListing } from '../../../shared/workspace/connections.js'
import { computed, shallowRef, watch } from 'vue'
import { appSettings, setSetting } from '../../composables/use-app-settings.js'
import { useConnectionDisplay } from '../../composables/use-connection-display.js'
import { ensureWslConnection, loadWslDistros } from '../../composables/use-connections.js'
import { useFolderBrowser } from '../../composables/use-folder-browser.js'
import FolderPathBrowser from './FolderPathBrowser.vue'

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
const selectedDistro = shallowRef('')

const {
  ensuring,
  connected,
  loadingPath,
  opening,
  activeConnectionId,
  inputPath,
  listing,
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
  resetBrowser,
  openAt,
  submitToChat,
} = useFolderBrowser({
  nameOf: () => selectedDistro.value,
  canSubmitExtra: () => Boolean(selectedDistro.value),
  beforeEmit: async (location) => {
    await setSetting('wslDistro', selectedDistro.value)
    await setSetting('wslPath', location.path)
  },
})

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

const alertText = computed(() => submitError.value || connectionError.value || pathErrorText.value)

const applyOverview = async (
  overview: ConnectionOverview | undefined,
  distro: string,
  preferred?: string,
) => {
  if (!overview) {
    connectionError.value = t('chat.connection.cannotConnect', { name: distro })
    return
  }

  activeConnectionId.value = overview.connection.id

  if (overview.state.state !== 'ready') {
    connectionError.value =
      connectionProblemText(overview.connection, overview.state) ||
      t('chat.connection.cannotConnect', { name: distro })
    return
  }

  await openAt(overview.state.home, preferred)
}

const connectDistro = async (distro: string, preferred?: string) => {
  const generation = beginConnection()

  try {
    const overview = await ensureWslConnection(distro)

    if (!isCurrent(generation)) {
      return
    }

    await applyOverview(overview, distro, preferred)
  } catch {
    if (!isCurrent(generation)) {
      return
    }

    connectionError.value = t('chat.connection.cannotConnect', { name: distro })
  } finally {
    finishConnection(generation)
  }
}

const applyDistros = (result: WslDistroListing) => {
  available.value = result.available
  distros.value = result.distros
}

const load = async () => {
  resetBrowser()
  available.value = null
  distros.value = []
  selectedDistro.value = ''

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
    applyDistros(await loadWslDistros(true))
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

const submit = async () => {
  const result = await submitToChat(props.containerId)

  if (!result) {
    return
  }

  if (result.kind === 'added') {
    emit('added', result.container)
  } else {
    emit('opened', result.container)
  }

  emit('update:modelValue', false)
}
</script>

<template>
  <PModal
    v-model="visible"
    width="520px"
    :heading="t('chat.wsl.title')"
    :aria-label="t('chat.wsl.title')"
    :close-on-outside-click="false"
  >
    <div v-if="showLoading" class="flex min-h-[22rem] items-center justify-center">
      <PSpinner />
    </div>

    <div v-else-if="showEmpty" class="flex min-h-[22rem] flex-col justify-center">
      <PEmpty :heading="t('chat.wsl.noDistros')">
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
    </div>

    <div v-else-if="showForm" class="flex min-h-[22rem] flex-col gap-2">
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

      <FolderPathBrowser
        v-if="connected || ensuring"
        id="wsl-folder-path"
        :model-value="inputPath"
        :listing="listing"
        :loading="ensuring || loadingPath"
        :error-text="alertText"
        :disabled="!connected || ensuring"
        @update:model-value="onPathInput"
        @commit="onPathCommit"
        @navigate="navigate"
      />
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
