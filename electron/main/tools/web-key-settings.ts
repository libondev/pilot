import type { WebKeyProviderId } from '../../../shared/tools/web-keys.js'
import { ipcMain } from 'electron'
import { ipcChannels } from '../../../shared/ipc/channels.js'
import { isWebFetchProvider } from '../../../shared/tools/web-fetch.js'
import { webKeyCredentialId } from '../../../shared/tools/web-keys.js'
import { isWebSearchProvider } from '../../../shared/tools/web-search.js'
import { credentialStore, withCredentialErrorAsync } from '../credentials.js'

/**
 * Search and fetch spend one key per vendor, so a save writes that vendor's entry. An empty key is how
 * the renderer removes one.
 */
const saveKey = (provider: WebKeyProviderId, apiKey: unknown) =>
  withCredentialErrorAsync(async () => {
    const key = typeof apiKey === 'string' ? apiKey.trim() : ''

    if (key) {
      await credentialStore.set(webKeyCredentialId(provider), key)
      return
    }

    await credentialStore.delete(webKeyCredentialId(provider))
  })

/** The renderer may write a web key but never read one back; only its hint crosses IPC. */
export const registerWebKeySettings = () => {
  ipcMain.handle(
    ipcChannels.tools.searchKey,
    async (_event, provider: unknown, apiKey: unknown) => {
      if (!isWebSearchProvider(provider)) {
        throw new Error('Unknown web search provider.')
      }

      await saveKey(provider, apiKey)
    },
  )

  ipcMain.handle(ipcChannels.tools.fetchKey, async (_event, provider: unknown, apiKey: unknown) => {
    if (!isWebFetchProvider(provider)) {
      throw new Error('Unknown web fetch provider.')
    }

    await saveKey(provider, apiKey)
  })
}
