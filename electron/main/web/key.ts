import type { WebKeyProviderId } from '../../../shared/tools/web-keys.js'
import { messageOf } from '../../../shared/core/guards.js'
import { webKeyCredentialId } from '../../../shared/tools/web-keys.js'
import { credentialStore } from '../credentials.js'

/** The stored key of one vendor, whichever tool asks for it. */
export const webKeyOf = async (provider: WebKeyProviderId): Promise<string | undefined> => {
  const id = webKeyCredentialId(provider)

  try {
    return credentialStore.has(id) ? await credentialStore.get(id) : undefined
  } catch (error) {
    throw new Error(`The ${provider} web key could not be read: ${messageOf(error)}`)
  }
}
