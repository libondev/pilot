import type { SecretProtector } from './credential-crypto.js'
import type { CredentialStore, ProtectorAvailability } from './credential-store.js'
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { afterEach, beforeEach, describe, expect, it } from 'vite-plus/test'
import { createCredentialStore, CredentialError } from './credential-store.js'

const protector: SecretProtector = {
  protect: (plaintext) => `wrapped:${Buffer.from(plaintext, 'utf8').toString('base64')}`,
  unprotect: (sealed) => {
    if (!sealed.startsWith('wrapped:')) {
      throw new Error('unexpected wrapper')
    }

    return Buffer.from(sealed.slice('wrapped:'.length), 'base64').toString('utf8')
  },
}

const available: ProtectorAvailability = { available: true }

const errorCode = (run: () => unknown) => {
  try {
    run()

    return 'ok'
  } catch (error) {
    return error instanceof CredentialError ? error.code : 'unexpected'
  }
}

describe('credential store', () => {
  let dir: string
  let file: string
  let store: CredentialStore

  const open = (machine: string, availability: ProtectorAvailability = available) =>
    createCredentialStore({
      file: () => file,
      machine: () => machine,
      protector,
      availability: () => availability,
    })

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'pilot-credentials-'))
    file = path.join(dir, 'secrets.json')
    store = open('machine-a')
  })

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  it('round-trips a key and writes only metadata and ciphertext', () => {
    store.set('deepseek-work', '  sk-super-secret-key  ')

    expect(store.get('deepseek-work')).toEqual({ apiKey: 'sk-super-secret-key' })
    expect(store.list()).toEqual([
      { id: 'deepseek-work', hint: '••••-key', updatedAt: expect.any(String) },
    ])

    const text = readFileSync(file, 'utf8')
    expect(text).not.toContain('sk-super-secret-key')
    expect(text).toContain('"deepseek-work"')
  })

  it.skipIf(process.platform === 'win32')('restricts the file to the current user', () => {
    store.set('work', 'sk-123456789')

    expect(statSync(file).mode & 0o777).toBe(0o600)
    expect(statSync(dir).mode & 0o777).toBe(0o700)
  })

  it('cannot decrypt a file copied to another machine', () => {
    store.set('work', 'sk-super-secret-key')

    expect(errorCode(() => open('machine-b').get('work'))).toBe('undecryptable')
  })

  it('replaces a key in place and can delete it', () => {
    store.set('work', 'sk-first-1111')
    store.set('work', 'sk-second-2222')

    expect(store.list()).toHaveLength(1)
    expect(store.get('work')).toEqual({ apiKey: 'sk-second-2222' })
    expect(store.delete('work')).toBe(true)
    expect(store.delete('work')).toBe(false)
    expect(store.list()).toEqual([])
    expect(errorCode(() => store.get('work'))).toBe('missing')
  })

  it('refuses to write when the OS keyring is unavailable', () => {
    const unavailable = open('machine-a', { available: false, reason: 'insecure' })

    expect(errorCode(() => unavailable.set('work', 'sk-123456789'))).toBe('unavailable')
    expect(existsSync(file)).toBe(false)
  })

  it('reports a keyring that refuses encryption as unavailable', () => {
    const failing = createCredentialStore({
      file: () => file,
      machine: () => 'machine-a',
      protector: {
        protect: () => {
          throw new Error('keyring is locked')
        },
        unprotect: () => '',
      },
      availability: () => available,
    })

    expect(errorCode(() => failing.set('work', 'sk-123456789'))).toBe('unavailable')
    expect(existsSync(file)).toBe(false)
  })

  it('rejects ids that cannot be a reference', () => {
    expect(errorCode(() => store.set('../work', 'sk-123456789'))).toBe('invalid')
    expect(errorCode(() => store.set('', 'sk-123456789'))).toBe('invalid')
  })

  it('reports a damaged secrets file instead of overwriting it', () => {
    writeFileSync(file, '{')

    expect(errorCode(() => store.list())).toBe('invalid')
    expect(readFileSync(file, 'utf8')).toBe('{')
  })

  it('refuses an entry written by a newer scheme', () => {
    store.set('work', 'sk-123456789')

    const value = JSON.parse(readFileSync(file, 'utf8'))
    value.credentials.work.scheme = 'some-future-scheme'
    writeFileSync(file, JSON.stringify(value))

    expect(errorCode(() => store.get('work'))).toBe('unsupported')
  })
})
