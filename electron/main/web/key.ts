import type { WebKeyProviderId } from '../../../shared/tools/web-keys.js'
import { messageOf } from '../../../shared/core/guards.js'
import { webKeyCredentialIds } from '../../../shared/tools/web-keys.js'
import { credentialStore } from '../credentials.js'

/**
 * The stored key of one vendor, whichever tool asks for it. Tries every id the provider's key may be
 * stored under, so a key written by an older naming scheme still reads.
 */
export const webKeyOf = async (provider: WebKeyProviderId): Promise<string | undefined> => {
  for (const id of webKeyCredentialIds(provider)) {
    let stored = false

    try {
      stored = credentialStore.has(id)
    } catch (error) {
      throw new Error(`The ${provider} web key could not be read: ${messageOf(error)}`)
    }

    if (!stored) {
      continue
    }

    try {
      return await credentialStore.get(id)
    } catch (error) {
      throw new Error(`The ${provider} web key could not be read: ${messageOf(error)}`)
    }
  }

  return undefined
}
