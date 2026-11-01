import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto'
import { assertCredentialId, credentialCipher, secretPurpose } from './credentials.js'

/**
 * The platform half of the envelope: safeStorage in the app, a stand-in in tests. Values are opaque
 * strings so the envelope does not have to know how the OS keystore represents its output. Both
 * sides are asynchronous because Electron deprecated every synchronous safeStorage call.
 */
export type SecretProtector = {
  protect: (plaintext: string) => Promise<string>
  unprotect: (sealed: string) => Promise<string>
}

const version = credentialCipher.version
const saltLength = 16
const ivLength = 12
const tagLength = 16
const keyLength = 32

const associatedData = (credentialId: string) =>
  Buffer.from(`${secretPurpose}\0${credentialId}`, 'utf8')

// The machine id is the second lock. An OS keychain that was migrated to another computer can unwrap
// the protector layer there, but the AES key below still needs the original machine id.
const deriveKey = (credentialId: string, machineId: string, salt: Buffer) =>
  Buffer.from(
    hkdfSync(
      'sha256',
      Buffer.from(machineId, 'utf8'),
      salt,
      associatedData(credentialId),
      keyLength,
    ),
  )

const encode = (buffer: Buffer) => buffer.toString('base64url')

/**
 * Encrypt with a key derived from this machine, then wrap that envelope in the OS keystore. Both
 * layers are required to read the value back: the first blocks a copied file, the second blocks
 * another account on the same computer.
 */
export const sealSecret = async (
  credentialId: string,
  plaintext: string,
  machineId: string,
  protector: SecretProtector,
): Promise<string> => {
  const id = assertCredentialId(credentialId)
  const salt = randomBytes(saltLength)
  const iv = randomBytes(ivLength)
  const cipher = createCipheriv('aes-256-gcm', deriveKey(id, machineId, salt), iv)
  cipher.setAAD(associatedData(id))
  const body = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()])
  const envelope = [
    version,
    encode(salt),
    encode(iv),
    encode(cipher.getAuthTag()),
    encode(body),
  ].join('.')

  return protector.protect(envelope)
}

export const openSecret = async (
  credentialId: string,
  sealed: string,
  machineId: string,
  protector: SecretProtector,
): Promise<string> => {
  const id = assertCredentialId(credentialId)
  let envelope: string

  try {
    envelope = await protector.unprotect(sealed)
  } catch (error) {
    throw new Error(
      'The OS keystore could not open this credential. It may have been saved by another user or on another computer.',
      { cause: error },
    )
  }

  const parts = envelope.split('.')
  const [versionPart, saltPart, ivPart, tagPart, bodyPart] = parts

  if (
    parts.length !== 5 ||
    versionPart !== version ||
    !saltPart ||
    !ivPart ||
    !tagPart ||
    !bodyPart
  ) {
    throw new Error('The saved credential has a malformed envelope.')
  }

  const salt = Buffer.from(saltPart, 'base64url')
  const iv = Buffer.from(ivPart, 'base64url')
  const tag = Buffer.from(tagPart, 'base64url')
  const body = Buffer.from(bodyPart, 'base64url')

  if (salt.length !== saltLength || iv.length !== ivLength || tag.length !== tagLength) {
    throw new Error('The saved credential has a malformed envelope.')
  }

  try {
    const decipher = createDecipheriv('aes-256-gcm', deriveKey(id, machineId, salt), iv)
    decipher.setAAD(associatedData(id))
    decipher.setAuthTag(tag)

    return Buffer.concat([decipher.update(body), decipher.final()]).toString('utf8')
  } catch (error) {
    throw new Error(
      'This credential cannot be decrypted on this computer. It was probably saved on another computer, or the OS keystore changed; enter the key again.',
      { cause: error },
    )
  }
}
