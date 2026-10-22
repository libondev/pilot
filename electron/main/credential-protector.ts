import type { SecretProtector } from '../../shared/credentials/credential-crypto.js'
import type { ProtectorAvailability } from '../../shared/credentials/credential-store.js'
import { safeStorage } from 'electron'
import process from 'node:process'

/**
 * safeStorage reports availability before it has a usable backend: on Linux without a keyring
 * Chromium silently falls back to a fixed key ("basic_text"), which is obfuscation, not encryption.
 * Refuse that backend instead of writing a weak secret and calling it protected.
 */
export const protectorAvailability = (): ProtectorAvailability => {
  if (!safeStorage.isEncryptionAvailable()) {
    return { available: false, reason: 'missing' }
  }

  if (process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text') {
    return { available: false, reason: 'insecure' }
  }

  return { available: true }
}

/** The OS half of the envelope. Only the main process ever holds an instance. */
export const osProtector: SecretProtector = {
  protect: (plaintext) => safeStorage.encryptString(plaintext).toString('base64'),
  unprotect: (sealed) => safeStorage.decryptString(Buffer.from(sealed, 'base64')),
}
