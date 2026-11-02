import { ipcMain } from 'electron'
import { ipcChannels } from '../../../shared/ipc/channels.js'
import { isWebSearchProvider, webSearchCredentialId } from '../../../shared/tools/web-search.js'
import { credentialStore, withCredentialErrorAsync } from '../credentials.js'

/** The renderer may write a search key but never read one back; only its hint crosses IPC. */
export const registerWebSearchSettings = () => {
  ipcMain.handle(
    ipcChannels.tools.searchKey,
    async (_event, provider: unknown, apiKey: unknown) => {
      if (!isWebSearchProvider(provider)) {
        throw new Error('Unknown web search provider.')
      }

      const key = typeof apiKey === 'string' ? apiKey.trim() : ''

      await withCredentialErrorAsync(async () => {
        if (key) {
          await credentialStore.set(webSearchCredentialId(provider), key)
          return
        }

        await credentialStore.delete(webSearchCredentialId(provider))
      })
    },
  )
}
