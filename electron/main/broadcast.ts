import { BrowserWindow } from 'electron'

/**
 * Pushes one payload to every window. A window can be destroyed between the lookup and the send,
 * so the check is part of the helper rather than left to each caller.
 */
export const broadcastToWindows = (channel: string, payload: unknown) => {
  for (const window of BrowserWindow?.getAllWindows?.() ?? []) {
    if (!window.isDestroyed()) {
      window.webContents.send(channel, payload)
    }
  }
}
