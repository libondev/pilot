import { ipcMain } from 'electron'
import { ipcChannels } from '../../../shared/ipc/channels.js'
import { broadcastToWindows } from '../broadcast.js'
import { listBackground, onBackgroundChanged, stopBackground } from './registry.js'

export const registerBackground = () => {
  ipcMain.handle(ipcChannels.background.list, (_event, sessionId: unknown) =>
    typeof sessionId === 'string' ? listBackground(sessionId) : [],
  )
  ipcMain.handle(ipcChannels.background.stop, async (_event, id: unknown) => {
    if (typeof id !== 'string') {
      return
    }

    await stopBackground(id)
  })

  onBackgroundChanged((change) => {
    broadcastToWindows(ipcChannels.background.changed, change)
  })
}
