import type { CredentialInfo, ProtectorAvailability } from '../../shared/credential-store.js'
import { ipcMain } from 'electron'
import { AppError } from '../../shared/app-error.js'
import { createCredentialStore, CredentialError } from '../../shared/credential-store.js'
import { secretsFileName } from '../../shared/credentials.js'
import { machineId } from '../../shared/device-id.js'
import { settingsPath } from '../../shared/settings-file.js'
import { osProtector, protectorAvailability } from './credential-protector.js'

export const credentialStore = createCredentialStore({
  file: () => settingsPath(secretsFileName),
  machine: machineId,
  protector: osProtector,
  availability: protectorAvailability,
})

export type CredentialStatus = {
  availability: ProtectorAvailability
  entries: CredentialInfo[]
}

const requireText = (value: unknown, name: string) => {
  if (typeof value !== 'string' || value.length === 0) {
    throw new Error(`${name} must be a non-empty string.`)
  }

  return value
}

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

// The renderer may list, replace and remove secrets, but there is deliberately no channel that
// returns a decrypted key: that value only travels from this store to the provider client.
export const registerCredentials = () => {
  ipcMain.handle('credentials:status', (): CredentialStatus =>
    withCredentialError(() => ({
      availability: credentialStore.availability(),
      entries: credentialStore.list(),
    })),
  )

  ipcMain.handle('credentials:set', (_event, credentialId: unknown, apiKey: unknown) =>
    withCredentialError(() =>
      credentialStore.set(requireText(credentialId, 'credentialId'), requireText(apiKey, 'apiKey')),
    ),
  )

  ipcMain.handle('credentials:delete', (_event, credentialId: unknown) =>
    withCredentialError(() => credentialStore.delete(requireText(credentialId, 'credentialId'))),
  )

  // Proof that this computer can decrypt the entry, without returning the key to the renderer.
  ipcMain.handle('credentials:verify', (_event, credentialId: unknown) =>
    withCredentialError(() => {
      credentialStore.get(requireText(credentialId, 'credentialId'))
      return true
    }),
  )
}
