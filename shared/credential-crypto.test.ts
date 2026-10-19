import type { SecretProtector } from './credential-crypto.js'
import { describe, expect, it } from 'vite-plus/test'
import { openSecret, SecretError, sealSecret } from './credential-crypto.js'

// Stands in for safeStorage so the envelope can be exercised without an Electron process.
const protector: SecretProtector = {
  protect: (plaintext) => `wrapped:${Buffer.from(plaintext, 'utf8').toString('base64')}`,
  unprotect: (sealed) => {
    if (!sealed.startsWith('wrapped:')) {
      throw new Error('unexpected wrapper')
    }

    return Buffer.from(sealed.slice('wrapped:'.length), 'base64').toString('utf8')
  },
}

const id = 'deepseek-work'
const machine = 'machine-a'
const payload = JSON.stringify({ apiKey: 'sk-super-secret-key' })

describe('credential envelope', () => {
  it('round-trips on the same machine', () => {
    const sealed = sealSecret(id, payload, machine, protector)

    expect(openSecret(id, sealed, machine, protector)).toBe(payload)
  })

  it('does not decrypt on another machine', () => {
    const sealed = sealSecret(id, payload, machine, protector)

    expect(() => openSecret(id, sealed, 'machine-b', protector)).toThrow(SecretError)
  })

  it('does not decrypt under another credential id', () => {
    const sealed = sealSecret(id, payload, machine, protector)

    expect(() => openSecret('another-id', sealed, machine, protector)).toThrow(SecretError)
  })

  it('rejects a tampered inner envelope', () => {
    const sealed = sealSecret(id, payload, machine, protector)
    const parts = protector.unprotect(sealed).split('.')
    parts[4] = Buffer.from('tampered').toString('base64url')
    const tampered = protector.protect(parts.join('.'))

    expect(() => openSecret(id, tampered, machine, protector)).toThrow(SecretError)
  })

  it('keeps the key out of the sealed value', () => {
    const sealed = sealSecret(id, payload, machine, protector)
    const envelope = Buffer.from(sealed.slice('wrapped:'.length), 'base64').toString('utf8')

    expect(sealed).not.toContain('sk-super-secret-key')
    expect(envelope).not.toContain('sk-super-secret-key')
  })

  it('uses a fresh salt for every write', () => {
    expect(sealSecret(id, payload, machine, protector)).not.toBe(
      sealSecret(id, payload, machine, protector),
    )
  })

  it('rejects a malformed envelope', () => {
    const malformed = protector.protect('v1.not-a-real-envelope')

    expect(() => openSecret(id, malformed, machine, protector)).toThrow(SecretError)
  })
})
