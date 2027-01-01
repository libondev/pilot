import type { Connection } from '../../shared/workspace/connections.js'
import { useMessage } from 'pxd/composables/use-message'
import { shallowRef } from 'vue'
import { errorText } from '../i18n/errors.js'
import { electronApi } from '../ipc/electron-api.js'
import { chatContainers, chatSessions } from './chat/state.js'
import { connectionDisplayName } from './use-connection-display.js'
import { ensureConnection } from './use-connections.js'

/** Whether a connection has a running reply or a live remote background process. */
const connectionHasActiveWork = async (connectionId: string): Promise<boolean> => {
  const containerIds = new Set(
    chatContainers.value
      .filter((container) => container.roots.some((root) => root.connectionId === connectionId))
      .map((container) => container.id),
  )

  if (containerIds.size === 0) {
    return false
  }

  const sessions = chatSessions.value.filter((session) => containerIds.has(session.containerId))

  if (sessions.some((session) => session.running || session.waiting)) {
    return true
  }

  for (const session of sessions) {
    try {
      const processes = await electronApi?.background.list(session.id)

      if (processes?.some((process) => process.status === 'running')) {
        return true
      }
    } catch {
      // A failed list leaves the decision to the user rather than blocking disconnect
    }
  }

  return false
}

export const useConnectionActions = () => {
  const { t } = useI18n()
  const showMessage = useMessage

  const dialogOpen = shallowRef(false)
  const dialogProps = shallowRef<{
    action: 'stop-codespace' | 'disconnect'
    connectionId: string
    name: string
  }>({ action: 'stop-codespace', connectionId: '', name: '' })

  const openDialog = (action: 'stop-codespace' | 'disconnect', connection: Connection) => {
    dialogProps.value = {
      action,
      connectionId: connection.id,
      name: connectionDisplayName(connection),
    }
    dialogOpen.value = true
  }

  const disconnect = async (connection: Connection): Promise<void> => {
    await electronApi?.connections.disconnect(connection.id)
    showMessage(
      t('chat.connection.disconnectedToast', { name: connectionDisplayName(connection) }),
      { variant: 'success' },
    )
  }

  const startCodespace = async (connection: Connection): Promise<void> => {
    await electronApi?.connections.startCodespace(connection.id)
    await ensureConnection(connection.id)
    showMessage(
      t('chat.connection.codespaceStartedToast', { name: connectionDisplayName(connection) }),
      { variant: 'success' },
    )
  }

  const confirmDisconnect = async (connection: Connection): Promise<void> => {
    if (await connectionHasActiveWork(connection.id)) {
      openDialog('disconnect', connection)
      return
    }

    try {
      await disconnect(connection)
    } catch (cause) {
      showMessage(errorText(cause), { variant: 'error' })
    }
  }

  return { dialogOpen, dialogProps, openDialog, startCodespace, confirmDisconnect }
}
