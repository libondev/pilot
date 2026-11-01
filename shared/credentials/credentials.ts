// Secrets are kept apart from settings.json and providers.json on purpose: a model definition is meant
// to be read, edited and synced, while a key is bound to one OS installation and must never leave it.

import { isRecord } from '../core/guards.js'

export const secretsFileName = 'secrets.json'

/**
 * The on-disk cipher format, in one place: `scheme` is recorded on every entry, and `version` is
 * embedded both in the envelope header and in the HKDF purpose, so bumping one without the other
 * would produce entries that report "unsupported scheme" and envelopes that report "malformed".
 *
 * `v1` also covers the move from the deprecated `encryptString`/`decryptString` to their async pair:
 * Electron guarantees the older output decrypts with `decryptStringAsync`, so the bytes never
 * changed. Bump this only when the envelope itself does — anything else turns every stored key
 * unreadable on the next launch.
 */
export const credentialCipher = {
  scheme: 'safeStorage+device-v1',
  version: 'v1',
} as const

// Stored per entry so a later protector can be added without guessing what an older cipher contains.
export const secretScheme = credentialCipher.scheme

/** Binds the envelope version into the associated data, so a future format cannot read this one. */
export const secretPurpose = `pilot/credential/${credentialCipher.version}`

export type CredentialEntry = {
  /** Protector that produced `cipher`; an unknown value is reported instead of guessed. */
  scheme: string
  /** Opaque output of the protector. Never logged and never sent to the renderer. */
  cipher: string
  /** Last four characters, enough to recognize a key without revealing it. */
  hint: string
  /** ISO timestamp of the last write. */
  updatedAt: string
}

export type SecretsFile = {
  version: 1
  credentials: Record<string, CredentialEntry>
}

/** Metadata the renderer is allowed to see; the cipher itself stays in the main process. */
export type CredentialInfo = {
  id: string
  hint: string
  updatedAt: string
}

/** Why a secret cannot be stored or read. The renderer turns these into guidance. */
export type ProtectorAvailability =
  | { available: true }
  | { available: false; reason: 'missing' | 'insecure' }

// A credential id is also a JSON key and a reference from providers.json, so keep it to characters that
// cannot be mistaken for a path segment. __proto__ already fails the leading-character rule.
const credentialIdPattern = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/
const reservedIds = new Set(['constructor', 'prototype'])

export const isCredentialId = (value: unknown): value is string =>
  typeof value === 'string' && credentialIdPattern.test(value) && !reservedIds.has(value)

export const assertCredentialId = (value: unknown): string => {
  if (!isCredentialId(value)) {
    throw new Error(
      'Credential ids are 1-64 characters from A-Z, a-z, 0-9, dot, underscore or dash, must start with a letter or digit, and must not be "constructor" or "prototype".',
    )
  }

  return value
}

/** A recognizable tail, never the key. Short values get no tail at all. */
export const hintFor = (apiKey: string) => {
  const key = apiKey.trim()

  return key.length < 8 ? '••••' : `••••${key.slice(-4)}`
}

const parseEntry = (id: string, value: unknown): CredentialEntry => {
  if (!isRecord(value)) {
    throw new Error(`secrets.json has a malformed entry for "${id}".`)
  }

  const { scheme, cipher, hint, updatedAt } = value

  if (
    typeof scheme !== 'string' ||
    typeof cipher !== 'string' ||
    cipher.length === 0 ||
    typeof hint !== 'string' ||
    typeof updatedAt !== 'string'
  ) {
    throw new Error(`secrets.json has an incomplete entry for "${id}".`)
  }

  return { scheme, cipher, hint, updatedAt }
}

export const parseSecretsFile = (value: unknown): SecretsFile => {
  if (!isRecord(value)) {
    throw new Error('secrets.json must contain a JSON object.')
  }

  if (value.version !== 1) {
    throw new Error('secrets.json was written by an unsupported version of Pilot.')
  }

  if (!isRecord(value.credentials)) {
    throw new Error('secrets.json must have a "credentials" object.')
  }

  const credentials: Record<string, CredentialEntry> = {}

  for (const [id, entry] of Object.entries(value.credentials)) {
    if (!isCredentialId(id)) {
      throw new Error(`secrets.json contains an invalid credential id: "${String(id)}".`)
    }

    credentials[id] = parseEntry(id, entry)
  }

  return { version: 1, credentials }
}
