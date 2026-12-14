import { describe, expect, it } from 'vite-plus/test'
import {
  catalogOf,
  isPublishedCatalog,
  noCatalogRef,
  projectCatalog,
  type PublishedCatalog,
} from './model-catalog.js'

const published: PublishedCatalog = {
  first: {
    api: 'https://first.test/v1',
    models: {
      'shared-rate': { limit: { context: 2000, output: 0 }, cost: { input: 1 } },
    },
  },
  second: {
    models: {
      'shared-rate': { limit: { context: 2000, output: 0 }, cost: { input: 1 } },
    },
  },
}

describe('isPublishedCatalog', () => {
  it('accepts what the server serves, figures and endpoints included', () => {
    expect(isPublishedCatalog(published)).toBe(true)
    // An endpoint the catalog omits and a model it publishes no figure for are both normal
    expect(isPublishedCatalog({ lone: { models: { m: {} } } })).toBe(true)
  })

  it('rejects a body whose fields are not the types the form reads them as', () => {
    expect(isPublishedCatalog({ p: { models: { m: { name: 42 } } } })).toBe(false)
    expect(isPublishedCatalog({ p: { models: { m: { limit: { context: '1000' } } } } })).toBe(false)
    expect(isPublishedCatalog({ p: { models: { m: { limit: '' } } } })).toBe(false)
    expect(isPublishedCatalog({ p: { models: { m: { cost: { input: '1' } } } } })).toBe(false)
    expect(isPublishedCatalog({ p: { models: { m: { modalities: { input: ['text'] } } } } })).toBe(
      false,
    )
    expect(isPublishedCatalog({ p: {} })).toBe(false)
    expect(isPublishedCatalog([])).toBe(false)
    expect(isPublishedCatalog(null)).toBe(false)
  })
})

describe('projectCatalog', () => {
  it('holds a figure two providers agree on once', () => {
    const payload = projectCatalog(published)

    expect(payload.p).toHaveLength(2)
    // One listing per provider, both pointing at the same pooled limits and price
    expect(payload.p[0]?.[2].slice(2)).toEqual(payload.p[1]?.[2].slice(2))
    expect(payload.l).toHaveLength(1)
    expect(payload.c).toHaveLength(1)
  })

  it('reads a published zero as no figure at all', () => {
    const [entry] = Object.values(catalogOf(projectCatalog(published)).providers.second!.models)

    expect(entry?.context).toBe(2000)
    expect(entry?.output).toBeUndefined()
  })

  it('leaves the endpoint empty for a provider that publishes none', () => {
    const catalog = catalogOf(projectCatalog(published))

    expect(catalog.providers.first?.api).toBe('https://first.test/v1')
    expect(catalog.providers.second).toEqual({
      models: {
        'shared-rate': {
          context: 2000,
          cost: { input: 1, output: 0, cacheRead: 0, cacheWrite: 0 },
        },
      },
    })
  })

  it('marks a missing price and modalities as absent rather than zero', () => {
    const payload = projectCatalog({ lone: { models: { m: {} } } })
    const [entry] = Object.values(catalogOf(payload).providers.lone!.models)

    expect(entry).toEqual({})
    expect(payload.c).toHaveLength(0)
    expect(payload.m).toHaveLength(0)
    expect(payload.p[0]?.[2][3]).toBe(noCatalogRef)
  })
})
