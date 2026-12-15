import type { RemoteModel } from '../../shared/providers/model-provider-schema.js'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vite-plus/test'
import { setDataDirForTest, writeTextAtomically } from '../../shared/storage/json-file.js'
import {
  deleteCachedProviderModels,
  providerModelsCacheFile,
  providerModelsFingerprint,
  pruneStaleProviderModelsCache,
  readCachedProviderModels,
  recentListedModels,
  rememberListedModels,
  resetProviderModelsCacheForTest,
  writeCachedProviderModels,
} from './provider-models-cache.js'

const endpoint = {
  baseUrl: 'https://api.example.com/v1',
  protocol: 'openai-completions' as const,
  auth: 'api-key' as const,
}

const sampleModels: RemoteModel[] = [
  { id: 'gpt-4o', name: 'GPT-4o', contextWindow: 128_000, maxTokens: 16_384 },
  { id: 'gpt-4o-mini' },
]

let dir: string

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'pilot-provider-models-cache-'))
  setDataDirForTest(dir)
  resetProviderModelsCacheForTest()
})

afterEach(() => {
  resetProviderModelsCacheForTest()
  setDataDirForTest(undefined)
  rmSync(dir, { recursive: true, force: true })
})

describe('providerModelsFingerprint', () => {
  it('ignores trailing slashes and header key order', () => {
    const a = providerModelsFingerprint({
      ...endpoint,
      baseUrl: 'https://api.example.com/v1///',
      headers: { 'X-B': '2', 'X-A': '1' },
    })
    const b = providerModelsFingerprint({
      ...endpoint,
      baseUrl: 'https://api.example.com/v1',
      headers: { 'X-A': '1', 'X-B': '2' },
    })

    expect(a).toBe(b)
  })

  it('changes when baseUrl, protocol, auth, or headers change', () => {
    const base = providerModelsFingerprint(endpoint)

    expect(
      providerModelsFingerprint({ ...endpoint, baseUrl: 'https://other.example.com/v1' }),
    ).not.toBe(base)
    expect(providerModelsFingerprint({ ...endpoint, protocol: 'openai-responses' })).not.toBe(base)
    expect(providerModelsFingerprint({ ...endpoint, auth: 'none' })).not.toBe(base)
    expect(
      providerModelsFingerprint({ ...endpoint, headers: { 'X-Version': '2025-01' } }),
    ).not.toBe(base)
  })
})

describe('provider-models-cache persistence', () => {
  it('persists and reloads cached models for matching fingerprints', () => {
    const fp = providerModelsFingerprint(endpoint)

    writeCachedProviderModels('openai', fp, sampleModels)
    resetProviderModelsCacheForTest()

    expect(readCachedProviderModels('openai', fp)).toEqual(sampleModels)
    expect(
      readCachedProviderModels(
        'openai',
        providerModelsFingerprint({ ...endpoint, protocol: 'anthropic-messages' }),
      ),
    ).toEqual([])
    expect(readCachedProviderModels('missing', fp)).toEqual([])
  })

  it('deletes a provider entry from disk', () => {
    const fp = providerModelsFingerprint(endpoint)

    writeCachedProviderModels('openai', fp, sampleModels)
    writeCachedProviderModels('other', fp, sampleModels)
    deleteCachedProviderModels('openai')
    resetProviderModelsCacheForTest()

    expect(readCachedProviderModels('openai', fp)).toEqual([])
    expect(readCachedProviderModels('other', fp)).toEqual(sampleModels)
  })

  it('prunes only stale entries whose fingerprint no longer matches', () => {
    const fpA = providerModelsFingerprint(endpoint)
    const fpB = providerModelsFingerprint({ ...endpoint, baseUrl: 'https://v2.example.com/v1' })

    writeCachedProviderModels('openai', fpA, sampleModels)
    pruneStaleProviderModelsCache('openai', fpA)
    expect(readCachedProviderModels('openai', fpA)).toEqual(sampleModels)

    pruneStaleProviderModelsCache('openai', fpB)
    resetProviderModelsCacheForTest()
    expect(readCachedProviderModels('openai', fpA)).toEqual([])
  })

  it('recovers gracefully when the cache file is corrupt', () => {
    const fp = providerModelsFingerprint(endpoint)

    writeTextAtomically(providerModelsCacheFile(), '{not valid json')

    expect(readCachedProviderModels('openai', fp)).toEqual([])
  })
})

describe('recentListedModels', () => {
  it('remembers recent listings by fingerprint', () => {
    const fp = providerModelsFingerprint(endpoint)

    rememberListedModels(fp, sampleModels)

    expect(recentListedModels(fp)).toEqual(sampleModels)
  })
})

it('isolates accounts, replacement keys and saved credential revisions at one endpoint', () => {
  const account = { id: 'a', updatedAt: '2026-01-01' }
  const original = providerModelsFingerprint(endpoint, account)
  const replacement = providerModelsFingerprint(endpoint, 'draft-key')
  rememberListedModels(original, sampleModels)
  rememberListedModels(replacement, [{ id: 'other' }])
  expect(recentListedModels(original)).toEqual(sampleModels)
  expect(recentListedModels(providerModelsFingerprint(endpoint, 'second-key'))).toBeUndefined()
  expect(replacement).not.toContain('draft-key')

  writeCachedProviderModels('provider', original, sampleModels)
  for (const next of [
    { ...account, id: 'b' },
    { ...account, updatedAt: '2026-01-02' },
  ]) {
    expect(readCachedProviderModels('provider', providerModelsFingerprint(endpoint, next))).toEqual(
      [],
    )
  }
  expect(readCachedProviderModels('provider', replacement)).toEqual([])
  expect(readCachedProviderModels('provider', providerModelsFingerprint(endpoint))).toEqual([])
})
