import type { CredentialStatus } from '../../shared/ipc/ipc-api.js'
import { ipcMain } from 'electron'
import { AppError } from '../../shared/core/app-error.js'
import {
  createCredentialStore,
  CredentialError,
} from '../../shared/credentials/credential-store.js'
import { secretsFileName } from '../../shared/credentials/credentials.js'
import { machineId } from '../../shared/credentials/device-id.js'
import { ipcChannels } from '../../shared/ipc/channels.js'
import { dataPath } from '../../shared/storage/json-file.js'
import { osProtector, protectorAvailability } from './credential-protector.js'

export const credentialStore = createCredentialStore({
  file: () => dataPath(secretsFileName),
  machine: machineId,
  protector: osProtector,
  availability: protectorAvailability,
})

// Credential failures carry a stable code; the renderer translates it instead of showing English.
export const withCredentialError = <T>(run: () => T): T => {
  try {
    return run()
  } catch (error) {
    if (error instanceof CredentialError) {
      throw new AppError(`credentials.${error.code}`)
    }

    throw error
  }
}

// The renderer can only read what exists. Keys are written and removed as part of saving a provider
// (`models.save`), and no channel ever returns a decrypted one: that value only travels from this
// store to the provider client.
export const registerCredentials = () => {
  ipcMain.handle(ipcChannels.credentials.status, (): CredentialStatus =>
    withCredentialError(() => ({
      availability: credentialStore.availability(),
      entries: credentialStore.list(),
    })),
  )
}
