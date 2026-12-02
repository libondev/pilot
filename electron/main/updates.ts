import { app, ipcMain, net } from 'electron'
import {
  isNewerVersion,
  latestReleaseOf,
  pilotReleasesFeedUrl,
  type UpdateCheck,
} from '../../shared/app/updates.js'
import { ipcChannels } from '../../shared/ipc/channels.js'
import { logWarn } from './log.js'

/**
 * The Atom feed, not `api.github.com`: the API allows 60 unauthenticated calls an hour per address,
 * shared with every client behind it, and answers 403 once that is spent.
 */
const checkTimeoutMs = 15_000

const checkUpdate = async (): Promise<UpdateCheck> => {
  const current = app.getVersion()

  try {
    const response = await net.fetch(pilotReleasesFeedUrl, {
      headers: { 'user-agent': `Pilot/${current}` },
      signal: AbortSignal.timeout(checkTimeoutMs),
    })

    if (!response.ok) {
      throw new Error(`GitHub answered ${response.status}`)
    }

    const latest = latestReleaseOf(await response.text())

    if (!latest) {
      throw new Error('the release feed lists no release')
    }

    return isNewerVersion(latest.tag, current)
      ? { status: 'newer', version: latest.tag, url: latest.url }
      : { status: 'current', version: latest.tag }
  } catch (cause) {
    logWarn('update', 'check failed', cause)

    return { status: 'failed' }
  }
}

export const registerUpdates = () => {
  ipcMain.handle(ipcChannels.app.version, () => app.getVersion())
  ipcMain.handle(ipcChannels.app.checkUpdate, () => checkUpdate())
}
