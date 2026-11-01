import type { SecretProtector } from './credential-crypto.js'
import type { CredentialInfo, ProtectorAvailability, SecretsFile } from './credentials.js'
import { mkdirSync } from 'node:fs'
import path from 'node:path'
import { messageOf } from '../core/guards.js'
import { readJson, writeTextAtomically } from '../storage/json-file.js'
import { openSecret, sealSecret } from './credential-crypto.js'
import { assertCredentialId, hintFor, parseSecretsFile, secretScheme } from './credentials.js'

export type CredentialStore = {
  list: () => CredentialInfo[]
  /** Whether an entry exists, without decrypting it. */
  has: (credentialId: string) => boolean
  /** Encrypts and stores `apiKey` under `credentialId`, replacing any previous value. */
  set: (credentialId: string, apiKey: string) => Promise<CredentialInfo>
  /** Decrypts on demand. Only the main process may call this; it must never cross IPC. */
  get: (credentialId: string) => Promise<string>
  delete: (credentialId: string) => Promise<boolean>
  availability: () => Promise<ProtectorAvailability>
}

export type CredentialStoreDeps = {
  /** Resolved on every call so tests and a future CLI can point at their own home. */
  file: () => string
  machine: () => string
  protector: SecretProtector
  // Asynchronous because the OS keystore is: Electron deprecated the synchronous availability check
  availability: () => Promise<ProtectorAvailability>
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
  // A fresh directory is created private; the file mode protects the secret even if the settings
  // directory already existed with wider permissions.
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

export const createCredentialStore = (deps: CredentialStoreDeps): CredentialStore => {
  // Encrypting spans an await, so a read-modify-write of the file is no longer atomic on its own:
  // two saves of different providers could each read the same file and the later write would drop
  // the other. Mutations therefore queue behind one another.
  let tail: Promise<unknown> = Promise.resolve()

  const serialized = <T>(run: () => Promise<T>): Promise<T> => {
    const next = tail.then(run, run)
    tail = next.then(
      () => undefined,
      () => undefined,
    )

    return next
  }

  const write = async (credentialId: string, apiKey: string): Promise<CredentialInfo> => {
    assertAvailable(await deps.availability())

    const id = checkId(credentialId)
    const key = apiKey.trim()

    // Only emptiness is rejected on purpose: a provider's key may be short or oddly formatted, and
    // guessing its shape here would refuse keys the provider itself accepts. `hintFor` handles the
    // short case by showing no tail at all.
    if (!key) {
      throw new CredentialError('invalid', 'An API key cannot be empty.')
    }

    const file = deps.file()
    const current = readSecrets(file)
    let cipher: string

    try {
      cipher = await sealSecret(id, key, deps.machine(), deps.protector)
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

  const get = async (credentialId: string): Promise<string> => {
    assertAvailable(await deps.availability())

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

    try {
      return await openSecret(id, entry.cipher, deps.machine(), deps.protector)
    } catch (error) {
      throw new CredentialError('undecryptable', messageOf(error), { cause: error })
    }
  }

  const list = (): CredentialInfo[] =>
    Object.entries(readSecrets(deps.file()).credentials).map(([id, entry]) => ({
      id,
      hint: entry.hint,
      updatedAt: entry.updatedAt,
    }))

  const has = (credentialId: string): boolean => {
    const id = checkId(credentialId)

    return Object.hasOwn(readSecrets(deps.file()).credentials, id)
  }

  const remove = async (credentialId: string): Promise<boolean> => {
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
    has,
    set: (credentialId, apiKey) => serialized(() => write(credentialId, apiKey)),
    get,
    delete: (credentialId) => serialized(() => remove(credentialId)),
    availability: deps.availability,
  }
}
