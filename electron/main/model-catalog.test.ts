import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import payload from 'virtual:model-catalog'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import { lookupCatalogEntry } from '../../shared/providers/model-catalog.js'
import {
  defaultModelContextWindow,
  defaultModelMaxTokens,
} from '../../shared/providers/model-provider-schema.js'

const published = {
  gateway: {
    api: 'https://gateway.test/v1',
    models: {
      'x-1': {
        name: 'X One',
        limit: { context: 1000, output: 100 },
        cost: { input: 1, output: 2, cache_read: 0.1, cache_write: 1.2 },
        modalities: { input: ['text', 'image'], output: ['text'] },
      },
    },
  },
}

const answered = (body: unknown = published, etag = 'W/"one"') =>
  new Response(JSON.stringify(body), { headers: etag ? { etag } : {} })

let files: typeof import('../../shared/storage/json-file.js')
let catalog: typeof import('./model-catalog.js')

beforeEach(async () => {
  vi.resetModules()
  files = await import('../../shared/storage/json-file.js')
  files.setDataDirForTest(mkdtempSync(join(tmpdir(), 'pilot-model-catalog-')))
  catalog = await import('./model-catalog.js')
})

afterEach(() => {
  files.setDataDirForTest(undefined)
  vi.unstubAllGlobals()
})

describe('shipped builtin catalog', () => {
  it('carries no non-positive limit and detects image models', () => {
    for (const tuple of Object.values(payload.models)) {
      expect(tuple[1] == null || tuple[1] > 0).toBe(true)
      expect(tuple[2] == null || tuple[2] > 0).toBe(true)
    }

    const noWindowId = Object.entries(payload.models).find(([, tuple]) => tuple[1] == null)?.[0]
    expect(noWindowId).toBeDefined()
    const entry = lookupCatalogEntry(payload, noWindowId!)
    expect(entry?.context ?? defaultModelContextWindow).toBe(128_000)
    expect(entry?.output ?? defaultModelMaxTokens).toBe(8_192)

    expect(
      lookupCatalogEntry(payload, 'gemini-2.5-flash-image')?.modalities?.output.includes('image'),
    ).toBe(true)
    expect(
      lookupCatalogEntry(payload, 'gemini-decision-2', {
        baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
        protocol: 'google-generative-ai',
      }),
    ).toMatchObject({
      type: 'decision',
      context: 262_144,
      cost: { input: 0.1, output: 0, cacheRead: 0, cacheWrite: 0 },
      thinkingLevels: [],
    })
    expect(lookupCatalogEntry(payload, 'claude-opus-4-6')?.thinkingLevels).toEqual([
      'off',
      'low',
      'medium',
      'high',
      'max',
    ])
    expect(lookupCatalogEntry(payload, 'gpt-4o')?.thinkingLevels).toEqual([])
    expect(lookupCatalogEntry(payload, 'mimo-v2.6-pro')?.thinkingLevels).toEqual(['off', 'high'])
  })
})

describe('refreshModelCatalog', () => {
  it('writes what the server published, so the form reads it from then on', async () => {
    const urls: string[] = []
    const sent: Headers[] = []

    vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
      urls.push(input)
      sent.push(new Headers(init?.headers))
      return answered()
    })

    expect(await catalog.refreshModelCatalog()).toBe('updated')
    expect(urls[0]).toBe('https://models.dev/api.json?type=all')
    expect(sent[0]?.get('user-agent')).toContain('Pilot')
    expect(sent[0]?.get('if-none-match')).toBeNull()

    const cached = catalog.modelCatalogPayload()
    expect(cached?.hosts['gateway.test']).toBe('gateway')
    expect(cached?.models['x-1']).toEqual(['X One', 1000, 100, [1, 2, 0.1, 1.2], 0, 1])
    expect(cached?.m).toEqual([['text', 'image'], ['text']])
    expect(files.readJson(files.dataPath('cache/model-catalog.json'))).toBeTruthy()
  })

  it('asks with the last tag, so an unchanged catalog costs one empty answer', async () => {
    const sent: Headers[] = []

    vi.stubGlobal('fetch', async (_input: string, init?: RequestInit) => {
      sent.push(new Headers(init?.headers))
      return sent.length === 1 ? answered() : new Response(null, { status: 304 })
    })

    await catalog.refreshModelCatalog()
    const before = catalog.modelCatalogPayload()

    expect(await catalog.refreshModelCatalog()).toBe('unchanged')
    expect(sent[1]?.get('if-none-match')).toBe('W/"one"')
    expect(catalog.modelCatalogPayload()).toEqual(before)
  })

  it('treats a refused check as a failure without writing cache', async () => {
    vi.stubGlobal('fetch', async () => new Response('slow down', { status: 429 }))

    expect(await catalog.refreshModelCatalog()).toBe('failed')
    expect(catalog.modelCatalogPayload()).toBeUndefined()
  })

  it('keeps the copy it has when the request fails', async () => {
    vi.stubGlobal('fetch', async () => answered())
    await catalog.refreshModelCatalog()

    const before = catalog.modelCatalogPayload()

    vi.stubGlobal('fetch', async () => {
      throw new Error('getaddrinfo ENOTFOUND models.dev')
    })

    expect(await catalog.refreshModelCatalog()).toBe('failed')
    expect(catalog.modelCatalogPayload()).toEqual(before)
  })

  it('keeps the copy it has when the answer is a shape this app cannot read', async () => {
    vi.stubGlobal('fetch', async () => answered())
    await catalog.refreshModelCatalog()

    const before = catalog.modelCatalogPayload()

    vi.stubGlobal('fetch', async () =>
      answered({ gateway: { models: { 'x-1': { name: 42 } } } }, 'W/"two"'),
    )

    expect(await catalog.refreshModelCatalog()).toBe('failed')
    expect(catalog.modelCatalogPayload()).toEqual(before)
  })

  it('reports a failure without touching the copy on disk', async () => {
    vi.stubGlobal('fetch', async () => new Response('<html>not json</html>', { status: 200 }))

    expect(await catalog.refreshModelCatalog()).toBe('failed')
    expect(catalog.modelCatalogPayload()).toBeUndefined()
  })

  it('fetches a fresh copy over a cache file that does not parse', async () => {
    files.writeTextAtomically(files.dataPath('cache/model-catalog.json'), '{ not json')
    vi.stubGlobal('fetch', async () => answered())

    expect(await catalog.refreshModelCatalog()).toBe('updated')
    expect(Object.keys(catalog.modelCatalogPayload()?.models ?? {})).toHaveLength(1)
  })

  it('answers nothing before the first check ever succeeded', () => {
    expect(catalog.modelCatalogPayload()).toBeUndefined()
  })

  it('shares one request between overlapping refreshes', async () => {
    let calls = 0

    vi.stubGlobal('fetch', async () => {
      calls += 1
      await new Promise((resolve) => setTimeout(resolve, 10))
      return answered()
    })

    const [first, second] = await Promise.all([
      catalog.refreshModelCatalog(),
      catalog.refreshModelCatalog(),
    ])

    expect(first).toBe('updated')
    expect(second).toBe('updated')
    expect(calls).toBe(1)
  })
})

describe('lookupCatalogModels', () => {
  it('never fetches when the model is already in the built-in catalog', async () => {
    let calls = 0
    vi.stubGlobal('fetch', async () => {
      calls += 1
      return answered()
    })

    const [entry] = await catalog.lookupCatalogModels({
      ids: ['claude-sonnet-4-6'],
      refreshOnMiss: true,
    })

    expect(entry?.context).toBeGreaterThan(0)
    expect(calls).toBe(0)
  })

  it('does not fetch on miss unless refreshOnMiss is enabled', async () => {
    let calls = 0
    vi.stubGlobal('fetch', async () => {
      calls += 1
      return answered()
    })

    const [entry] = await catalog.lookupCatalogModels({ ids: ['brand-new-model-999'] })

    expect(entry).toBeNull()
    expect(calls).toBe(0)
  })

  it('fetches on miss when refreshOnMiss is true, then respects cooldown on further misses', async () => {
    let calls = 0
    vi.stubGlobal('fetch', async () => {
      calls += 1
      return answered()
    })

    const [found] = await catalog.lookupCatalogModels({
      ids: ['x-1'],
      refreshOnMiss: true,
    })

    expect(found).toEqual({
      name: 'X One',
      context: 1000,
      output: 100,
      cost: { input: 1, output: 2, cacheRead: 0.1, cacheWrite: 1.2 },
      modalities: { input: ['text', 'image'], output: ['text'] },
    })
    expect(calls).toBe(1)

    // Another unknown local model (e.g. Ollama custom tag) within cooldown triggers no extra fetch.
    const [unknown] = await catalog.lookupCatalogModels({
      ids: ['my-local-ollama-model'],
      refreshOnMiss: true,
    })

    expect(unknown).toBeNull()
    expect(calls).toBe(1)
  })

  it('announces the refresh that lands after a miss timed out, so the row can fill later', async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })

    vi.stubGlobal('fetch', async () => {
      await gate
      return answered()
    })

    const announced = new Promise<void>((resolve) => {
      const stop = catalog.onModelCatalogUpdated(() => {
        stop()
        resolve()
      })
    })

    const [missed] = await catalog.lookupCatalogModels(
      { ids: ['x-1'], refreshOnMiss: true },
      { waitMs: 5 },
    )

    expect(missed).toBeNull()

    release()
    await announced

    const [found] = await catalog.lookupCatalogModels({ ids: ['x-1'] })

    expect(found?.cost).toEqual({ input: 1, output: 2, cacheRead: 0.1, cacheWrite: 1.2 })
  })

  it('announces only a refresh that actually rewrote the local copy', async () => {
    let notified = 0
    const stop = catalog.onModelCatalogUpdated(() => {
      notified += 1
    })

    vi.stubGlobal('fetch', async () => new Response('slow down', { status: 429 }))
    expect(await catalog.refreshModelCatalog()).toBe('failed')

    vi.stubGlobal('fetch', async () => new Response(null, { status: 304 }))
    expect(await catalog.refreshModelCatalog()).toBe('unchanged')
    expect(notified).toBe(0)

    vi.stubGlobal('fetch', async () => answered())
    expect(await catalog.refreshModelCatalog()).toBe('updated')
    expect(notified).toBe(1)

    stop()
    vi.stubGlobal('fetch', async () => answered(published, 'W/"two"'))
    expect(await catalog.refreshModelCatalog()).toBe('updated')
    expect(notified).toBe(1)
  })

  it('falls back to the built-in catalog when the disk cache does not have the model', async () => {
    let calls = 0
    vi.stubGlobal('fetch', async () => {
      calls += 1
      return answered()
    })

    // Populate disk cache with only `x-1`
    await catalog.refreshModelCatalog()
    expect(calls).toBe(1)

    // Built-in model still resolves without another network call
    const [entry] = await catalog.lookupCatalogModels({
      ids: ['claude-sonnet-4-6'],
      refreshOnMiss: true,
    })

    expect(entry?.context).toBeGreaterThan(0)
    expect(calls).toBe(1)
  })

  it('ignores an unversioned disk cache without fetching when the built-in catalog hits', async () => {
    let calls = 0
    vi.stubGlobal('fetch', async () => {
      calls += 1
      return answered()
    })

    files.writeTextAtomically(
      files.dataPath('cache/model-catalog.json'),
      JSON.stringify({ payload: { m: [], models: {}, hosts: {}, overrides: {} } }),
    )

    expect(catalog.modelCatalogPayload()).toBeUndefined()

    const [entry] = await catalog.lookupCatalogModels({
      ids: ['gemini-decision-2'],
      hints: {
        baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
        protocol: 'google-generative-ai',
      },
      refreshOnMiss: true,
    })

    expect(entry?.type).toBe('decision')
    expect(entry?.context).toBe(262_144)
    expect(calls).toBe(0)
  })
})
