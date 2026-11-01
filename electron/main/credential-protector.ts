import type { SecretProtector } from '../../shared/credentials/credential-crypto.js'
import type { ProtectorAvailability } from '../../shared/credentials/credentials.js'
import { safeStorage } from 'electron'
import process from 'node:process'

/**
 * The Linux backends that wrap the key in the desktop keyring. Listed as what is accepted rather than
 * what is not: `basic_text` is the fixed key Chromium falls back to (obfuscation, not encryption) and
 * `unknown` is what the call reports before `ready`, so anything new fails closed until it is named
 * here on purpose.
 */
const secureBackends = new Set(['gnome_libsecret', 'kwallet', 'kwallet5', 'kwallet6'])

/**
 * safeStorage answers "encryption is available" before it has a usable backend, so on Linux the
 * selected backend is checked as well.
 *
 * The check is asynchronous because Electron deprecated `isEncryptionAvailable`: the async encryptor
 * is initialized lazily the first time it is touched, and only this call reports whether it came up.
 */
export const protectorAvailability = async (): Promise<ProtectorAvailability> => {
  if (!(await safeStorage.isAsyncEncryptionAvailable())) {
    return { available: false, reason: 'missing' }
  }

  if (
    process.platform === 'linux' &&
    !secureBackends.has(safeStorage.getSelectedStorageBackend())
  ) {
    return { available: false, reason: 'insecure' }
  }

  return { available: true }
}

/**
 * The OS half of the envelope. Only the main process ever holds an instance.
 *
 * Both directions use the async safeStorage API, because the synchronous `encryptString` and
 * `decryptString` are deprecated. Existing secrets still read here: Electron guarantees that data
 * written by `encryptString` decrypts with `decryptStringAsync`, which is why the on-disk scheme did
 * not have to move.
 *
 * `shouldReEncrypt` is dropped deliberately. Electron sets it when the key was rotated or a stronger
 * one became available, and acting on it means writing the value back into secrets.json — a file only
 * the store may write, and a rewrite this layer cannot make atomic with the caller's read. What that
 * costs: a secret stays under the older key instead of being upgraded. If that ever matters, the
 * store is where to fix it, by re-sealing a value it just read.
 */
export const osProtector: SecretProtector = {
  protect: async (plaintext) =>
    (await safeStorage.encryptStringAsync(plaintext)).toString('base64'),
  unprotect: async (sealed) =>
    (await safeStorage.decryptStringAsync(Buffer.from(sealed, 'base64'))).result,
}
