// Secrets are kept apart from settings.json and models.json on purpose: a model definition is meant
// to be read, edited and synced, while a key is bound to one OS installation and must never leave it.

export const secretsFileName = 'secrets.json'

// Stored per entry so a later protector can be added without guessing what an older cipher contains.
export const secretScheme = 'safeStorage+device-v1'

/** What gets encrypted. An object instead of a bare string leaves room for OAuth fields later. */
export type SecretPayload = { apiKey: string }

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

// A credential id is also a JSON key and a reference from models.json, so keep it to characters that
// cannot be mistaken for a path segment. __proto__ already fails the leading-character rule.
const credentialIdPattern = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/
const reservedIds = new Set(['constructor', 'prototype'])

export const isCredentialId = (value: unknown): value is string =>
  typeof value === 'string' && credentialIdPattern.test(value) && !reservedIds.has(value)

export const assertCredentialId = (value: unknown): string => {
  if (!isCredentialId(value)) {
    throw new Error(
      'Credential ids are 1-64 letters, digits, dots, underscores or dashes and must not be a reserved word.',
    )
  }

  return value
}

/** A recognizable tail, never the key. Short values get no tail at all. */
export const hintFor = (apiKey: string) => {
  const key = apiKey.trim()

  return key.length < 8 ? '••••' : `••••${key.slice(-4)}`
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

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

export const parseSecretPayload = (value: unknown): SecretPayload => {
  if (!isRecord(value) || typeof value.apiKey !== 'string' || value.apiKey.length === 0) {
    throw new Error('The stored credential does not contain an API key.')
  }

  return { apiKey: value.apiKey }
}
