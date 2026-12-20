<script setup lang="ts">
import type { Connection } from '../../../shared/workspace/connections.js'
import type { ListOptionEntry } from 'pxd'
import PPopover from 'pxd/components/popover'
import { useMessage } from 'pxd/composables/use-message'
import { computed, markRaw, shallowRef } from 'vue'
import ITablerLoader2 from '~icons/tabler/loader-2'
import ITablerPlayerStop from '~icons/tabler/player-stop'
import ITablerPlug from '~icons/tabler/plug'
import ITablerPlugConnected from '~icons/tabler/plug-connected'
import ITablerPlugConnectedX from '~icons/tabler/plug-connected-x'
import ITablerPlugOff from '~icons/tabler/plug-off'
import ITablerPower from '~icons/tabler/power'
import ITablerRefresh from '~icons/tabler/refresh'
import { defaultChatContainerId } from '../../../shared/chat/chat.js'
import { chatContainers } from '../../composables/chat/state.js'
import { useConnectionActions } from '../../composables/use-connection-actions.js'
import {
  connectionDisplayName,
  remoteConnectionIdOf,
  useConnectionDisplay,
} from '../../composables/use-connection-display.js'
import { connectionOverviewOf, ensureConnection } from '../../composables/use-connections.js'
import { useChatSessionContext } from '../../contexts/chat-session.js'
import { errorText } from '../../i18n/errors.js'
import { electronApi } from '../../ipc/electron-api.js'
import ConnectionActionDialog from '../connection/ConnectionActionDialog.vue'

const { t } = useI18n()
const showMessage = useMessage
const chat = useChatSessionContext()
const { connectionStatusText } = useConnectionDisplay()
const { disconnectOrConfirm, startCodespace } = useConnectionActions()

const menu = shallowRef<InstanceType<typeof PPopover>>()
const acting = shallowRef(false)
const dialogOpen = shallowRef(false)
const dialogAction = shallowRef<'stop-codespace' | 'disconnect'>('stop-codespace')
const dialogConnectionId = shallowRef('')
const dialogName = shallowRef('')

const currentContainerId = computed(() => {
  const containerId = chat.chat.value?.session.containerId

  if (!containerId) {
    return ''
  }

  const known =
    !chatContainers.value.length ||
    chatContainers.value.some((container) => container.id === containerId)

  return known ? containerId : defaultChatContainerId
})

const currentContainer = computed(() =>
  chatContainers.value.find((container) => container.id === currentContainerId.value),
)

const remoteConnectionId = computed(() => {
  const container = currentContainer.value

  return container ? remoteConnectionIdOf(container.roots) : null
})

const overview = computed(() =>
  remoteConnectionId.value ? connectionOverviewOf(remoteConnectionId.value) : undefined,
)

const connection = computed(() => overview.value?.connection)
const state = computed(() => overview.value?.state ?? { state: 'unknown' as const })

const visible = computed(() => remoteConnectionId.value !== null && overview.value !== undefined)

const statusKey = computed(() => {
  if (!connection.value) {
    return 'connecting'
  }

  if (state.value.state === 'ready') {
    return 'ready'
  }

  if (state.value.state === 'disconnected') {
    return 'disconnected'
  }

  if (state.value.state === 'unavailable') {
    return state.value.reason === 'codespace_stopped' ? 'stopped' : 'unavailable'
  }

  return 'connecting'
})

const statusLabel = computed(() => {
  const current = connection.value

  if (!current) {
    return ''
  }

  if (state.value.state === 'ready') {
    return t('chat.connection.connected', { name: connectionDisplayName(current) })
  }

  return connectionStatusText(current, state.value)
})

const statusIcon = computed(() => {
  switch (statusKey.value) {
    case 'ready':
      return markRaw(ITablerPlugConnected)
    case 'disconnected':
      return markRaw(ITablerPlug)
    case 'stopped':
    case 'unavailable':
      return markRaw(ITablerPlugConnectedX)
    default:
      return markRaw(ITablerLoader2)
  }
})

const statusIconClass = computed(() => {
  switch (statusKey.value) {
    case 'ready':
      return 'text-green-700'
    case 'stopped':
      return 'text-amber-700'
    case 'unavailable':
      return 'text-red-700'
    case 'connecting':
      return 'text-foreground-secondary motion-safe:animate-spin'
    default:
      return 'text-foreground-secondary'
  }
})

const actionOptions = computed<ListOptionEntry[]>(() => {
  const current = connection.value

  if (!current) {
    return []
  }

  if (state.value.state === 'ready') {
    if (current.kind === 'codespace') {
      return [
        {
          label: t('chat.connection.stopCodespace'),
          value: 'stop-codespace',
          icon: markRaw(ITablerPlayerStop),
          variant: 'warning',
        },
      ]
    }

    return [
      {
        label: t('chat.connection.disconnect'),
        value: 'disconnect',
        icon: markRaw(ITablerPlugOff),
        variant: 'warning',
      },
    ]
  }

  if (state.value.state === 'disconnected') {
    return [
      {
        label: t('chat.connection.connect'),
        value: 'connect',
        icon: markRaw(ITablerPlugConnected),
      },
    ]
  }

  if (state.value.state === 'unavailable') {
    if (current.kind === 'codespace' && state.value.reason === 'codespace_stopped') {
      return [
        {
          label: t('chat.codespace.start'),
          value: 'start-codespace',
          icon: markRaw(ITablerPower),
        },
      ]
    }

    return [
      {
        label: t('chat.connection.retry'),
        value: 'retry',
        icon: markRaw(ITablerRefresh),
      },
    ]
  }

  return []
})

const canOpenMenu = computed(() => actionOptions.value.length > 0 && !acting.value)

const openDialog = (action: 'stop-codespace' | 'disconnect', target: Connection) => {
  dialogAction.value = action
  dialogConnectionId.value = target.id
  dialogName.value = connectionDisplayName(target)
  dialogOpen.value = true
}

const runAction = async (work: () => Promise<void>) => {
  acting.value = true

  try {
    await work()
  } catch (cause) {
    showMessage(errorText(cause), { variant: 'error' })
  } finally {
    acting.value = false
  }
}

const onAction = (value: unknown) => {
  const target = connection.value

  if (!target) {
    return
  }

  void menu.value?.hide()

  if (value === 'stop-codespace') {
    openDialog('stop-codespace', target)
    return
  }

  if (value === 'disconnect') {
    void runAction(() => disconnectOrConfirm(target, () => openDialog('disconnect', target)))
    return
  }

  if (value === 'connect' || value === 'retry') {
    void runAction(async () => {
      await ensureConnection(target.id)
    })
    return
  }

  if (value === 'start-codespace') {
    void runAction(() => startCodespace(target))
  }
}
</script>

<template>
  <div v-if="visible" class="flex items-center">
    <PPopover
      ref="menu"
      trigger="click"
      position="bottom-start"
      :disabled="!canOpenMenu"
      :agent="false"
      content-class="p-1.5 bg-background-100 shadow-border-menu rounded-xl"
    >
      <PButton
        icon-only
        size="xs"
        variant="ghost"
        class="text-gray-900"
        :title="statusLabel"
        :aria-label="statusLabel"
        :loading="acting"
        :disabled="!canOpenMenu && !acting"
      >
        <component :is="statusIcon" :class="statusIconClass" />
      </PButton>

      <template #content>
        <div class="w-56 flex flex-col gap-1">
          <p class="m-0 px-2 pt-1 text-xs text-foreground-secondary">{{ statusLabel }}</p>
          <PList :options="actionOptions" @update:model-value="onAction" />
        </div>
      </template>
    </PPopover>

    <ConnectionActionDialog
      v-model="dialogOpen"
      :action="dialogAction"
      :connection-id="dialogConnectionId"
      :name="dialogName"
    />
  </div>
</template>
