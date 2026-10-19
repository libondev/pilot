import type { SecretProtector } from './credential-crypto.js'
import type {
  CredentialInfo,
  ProtectorAvailability,
  SecretPayload,
  SecretsFile,
} from './credentials.js'
import { mkdirSync } from 'node:fs'
import path from 'node:path'
import { openSecret, sealSecret } from './credential-crypto.js'
import {
  assertCredentialId,
  hintFor,
  parseSecretPayload,
  parseSecretsFile,
  secretScheme,
} from './credentials.js'
import { readJson, writeTextAtomically } from './settings-file.js'

export type { CredentialInfo, ProtectorAvailability } from './credentials.js'

export type CredentialStore = {
  list: () => CredentialInfo[]
  /** Encrypts and stores `apiKey` under `credentialId`, replacing any previous value. */
  set: (credentialId: string, apiKey: string) => CredentialInfo
  /** Decrypts on demand. Only the main process may call this; it must never cross IPC. */
  get: (credentialId: string) => SecretPayload
  delete: (credentialId: string) => boolean
  availability: () => ProtectorAvailability
}

export type CredentialStoreDeps = {
  /** Resolved on every call so tests and a future CLI can point at their own home. */
  file: () => string
  machine: () => string
  protector: SecretProtector
  availability: () => ProtectorAvailability
}

export type CredentialErrorCode =
  | 'unavailable'
  | 'invalid'
  | 'missing'
  | 'unsupported'
  | 'undecryptable'

export class CredentialError extends Error {
  readonly code: CredentialErrorCode

  constructor(code: CredentialErrorCode, message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'CredentialError'
    this.code = code
  }
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error))

const readSecrets = (file: string): SecretsFile => {
  let value: unknown

  try {
    value = readJson<unknown>(file)
  } catch (error) {
    throw new CredentialError('invalid', `secrets.json could not be read: ${messageOf(error)}`, {
      cause: error,
    })
  }

  if (value === undefined) {
    return { version: 1, credentials: {} }
  }

  try {
    return parseSecretsFile(value)
  } catch (error) {
    throw new CredentialError('invalid', `secrets.json is not usable: ${messageOf(error)}`, {
      cause: error,
    })
  }
}

const writeSecrets = (file: string, secrets: SecretsFile) => {
  // A fresh directory is created private; the file mode protects the secret even if ~/.pilot already
  // existed with wider permissions.
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  writeTextAtomically(file, `${JSON.stringify(secrets, null, 2)}\n`, 0o600)
}

const checkId = (credentialId: string) => {
  try {
    return assertCredentialId(credentialId)
  } catch (error) {
    throw new CredentialError('invalid', messageOf(error), { cause: error })
  }
}

const assertAvailable = (availability: ProtectorAvailability) => {
  if (!availability.available) {
    throw new CredentialError(
      'unavailable',
      availability.reason === 'insecure'
        ? 'The OS keyring is not encrypting secrets, so Pilot will not store an API key. Unlock or install a system keyring and try again.'
        : 'No OS keyring is available, so Pilot will not store an API key. Unlock or install a system keyring and try again.',
    )
  }
}

const decode = (id: string, raw: string): SecretPayload => {
  try {
    return parseSecretPayload(JSON.parse(raw))
  } catch (error) {
    throw new CredentialError(
      'invalid',
      `Credential "${id}" does not contain a readable API key.`,
      { cause: error },
    )
  }
}

export const createCredentialStore = (deps: CredentialStoreDeps): CredentialStore => {
  const set = (credentialId: string, apiKey: string): CredentialInfo => {
    assertAvailable(deps.availability())

    const id = checkId(credentialId)
    const key = apiKey.trim()

    if (!key) {
      throw new CredentialError('invalid', 'An API key cannot be empty.')
    }

    const file = deps.file()
    const current = readSecrets(file)
    const payload: SecretPayload = { apiKey: key }
    let cipher: string

    try {
      cipher = sealSecret(id, JSON.stringify(payload), deps.machine(), deps.protector)
    } catch (error) {
      // Covers both an unreadable machine id and a keyring that refuses to encrypt mid-write
      throw new CredentialError(
        'unavailable',
        `The credential could not be encrypted on this computer: ${messageOf(error)}`,
        { cause: error },
      )
    }

    const entry = {
      scheme: secretScheme,
      cipher,
      hint: hintFor(key),
      updatedAt: new Date().toISOString(),
    }

    writeSecrets(file, {
      ...current,
      credentials: { ...current.credentials, [id]: entry },
    })

    return { id, hint: entry.hint, updatedAt: entry.updatedAt }
  }

  const get = (credentialId: string): SecretPayload => {
    assertAvailable(deps.availability())

    const id = checkId(credentialId)
    const entry = readSecrets(deps.file()).credentials[id]

    if (!entry) {
      throw new CredentialError('missing', `No credential named "${id}" is stored.`)
    }

    if (entry.scheme !== secretScheme) {
      throw new CredentialError(
        'unsupported',
        `Credential "${id}" uses an unsupported scheme: ${entry.scheme}.`,
      )
    }

    let raw: string

    try {
      raw = openSecret(id, entry.cipher, deps.machine(), deps.protector)
    } catch (error) {
      throw new CredentialError('undecryptable', messageOf(error), { cause: error })
    }

    return decode(id, raw)
  }

  const list = (): CredentialInfo[] =>
    Object.entries(readSecrets(deps.file()).credentials).map(([id, entry]) => ({
      id,
      hint: entry.hint,
      updatedAt: entry.updatedAt,
    }))

  const remove = (credentialId: string): boolean => {
    const id = checkId(credentialId)
    const file = deps.file()
    const current = readSecrets(file)

    if (!Object.hasOwn(current.credentials, id)) {
      return false
    }

    const credentials = { ...current.credentials }
    delete credentials[id]
    writeSecrets(file, { ...current, credentials })

    return true
  }

  return {
    list,
    set,
    get,
    delete: remove,
    availability: deps.availability,
  }
}
