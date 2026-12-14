import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test'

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
  // The cache is read once per process, so each test needs its own module instance
  vi.resetModules()
  files = await import('../../shared/storage/json-file.js')
  files.setDataDirForTest(mkdtempSync(join(tmpdir(), 'pilot-model-catalog-')))
  catalog = await import('./model-catalog.js')
})

afterEach(() => {
  files.setDataDirForTest(undefined)
  vi.unstubAllGlobals()
})

describe('refreshModelCatalog', () => {
  it('writes what the server published, so the form reads it from then on', async () => {
    const sent: Headers[] = []

    vi.stubGlobal('fetch', async (_input: string, init?: RequestInit) => {
      sent.push(new Headers(init?.headers))

      return answered()
    })

    expect(await catalog.refreshModelCatalog()).toBe('updated')

    // A client the server can name and contact, not an anonymous `node`
    expect(sent[0]?.get('user-agent')).toContain('Pilot')
    expect(sent[0]?.get('if-none-match')).toBeNull()

    const payload = catalog.modelCatalogPayload()

    expect(payload?.p).toEqual([['gateway', 'https://gateway.test/v1', [0, 0, 0, 0, 0]]])
    expect(payload?.l).toEqual([[1000, 100]])
    expect(payload?.c).toEqual([[1, 2, 0.1, 1.2]])
    expect(payload?.m).toEqual([[['text', 'image'], ['text']]])
    expect(files.readJson(files.dataPath('model-catalog.json'))).toBeTruthy()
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

    // A 304 carries no body, so the copy from the first answer stays
    expect(catalog.modelCatalogPayload()).toEqual(before)
  })

  it('treats a refused check as a failure the next click asks again', async () => {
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

    // Parses, but a name the form would call `trim()` on is not a name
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
    files.writeTextAtomically(files.dataPath('model-catalog.json'), '{ not json')

    vi.stubGlobal('fetch', async () => answered())

    expect(await catalog.refreshModelCatalog()).toBe('updated')
    expect(catalog.modelCatalogPayload()?.p).toHaveLength(1)
  })

  it('answers nothing before the first check ever succeeded', () => {
    expect(catalog.modelCatalogPayload()).toBeUndefined()
  })

  it('shares one request — and one announcement — between two clicks that overlap', async () => {
    const heard: string[] = []
    let calls = 0

    catalog.setModelCatalogListener(() => heard.push('updated'))

    vi.stubGlobal('fetch', async () => {
      calls += 1
      // Slow enough that the second click starts while the first is still out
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
    expect(heard).toEqual(['updated'])
  })
})
