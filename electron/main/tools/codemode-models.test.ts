import type { ChatUsageRequest } from '../../../shared/chat/chat.js'
import type { Models } from '@earendil-works/pi-ai'
import { describe, expect, it, vi } from 'vite-plus/test'
import { createCodemodeModelsGlobals, MAX_CONCURRENT_MODEL_CALLS } from './codemode-models.js'
import { codemodeModule } from './codemode.js'

const fakeUsage = {
  input: 10,
  output: 5,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 15,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
}

const makeFakeModels = () => {
  let active = 0
  let peak = 0
  const classifyImpl = vi.fn(async () => {
    active += 1
    peak = Math.max(peak, active)
    await new Promise((resolve) => setTimeout(resolve, 20))
    active -= 1

    return {
      answers: { ok: true },
      stopReason: 'stop',
      usage: fakeUsage,
    }
  })
  const generateImagesImpl = vi.fn(async () => ({
    output: [{ type: 'image', data: 'abc', mimeType: 'image/png' }],
    stopReason: 'stop',
    usage: fakeUsage,
  }))
  const classifierModel = {
    id: 'clf-1',
    name: 'Classifier',
    type: 'classifier',
    provider: 'test',
    headers: { Authorization: 'secret' },
  }
  const imageModel = {
    id: 'img-1',
    name: 'Image',
    type: 'image',
    provider: 'test',
    headers: { 'x-key': 'secret' },
  }

  const models = {
    getModelsOfType: (type: string) => {
      if (type === 'classifier') {
        return [classifierModel]
      }

      if (type === 'image') {
        return [imageModel]
      }

      return []
    },
    getAvailableOfType: async (type: string) => (type === 'classifier' ? [classifierModel] : []),
    getModelOfType: (type: string, provider: string, id: string) => {
      if (type === 'classifier' && provider === 'test' && id === 'clf-1') {
        return classifierModel
      }

      if (type === 'image' && provider === 'test' && id === 'img-1') {
        return imageModel
      }

      return undefined
    },
    classify: classifyImpl,
    generateImages: generateImagesImpl,
  } as unknown as Models

  return { models, classifyImpl, generateImagesImpl, getPeak: () => peak }
}

const byName = (globals: ReturnType<typeof createCodemodeModelsGlobals>, name: string) =>
  globals.find((entry) => entry.name === name)!

describe('codemode models namespace', () => {
  it('strips headers from model catalog entries and rejects unknown model types', async () => {
    const { models } = makeFakeModels()
    const globals = createCodemodeModelsGlobals({ models, addSideUsage: () => {} })
    const signal = new AbortController().signal

    const listed = (await byName(globals, 'models.getModelsOfType').execute(['classifier'], {
      signal,
    })) as Record<string, unknown>[]
    expect(listed).toHaveLength(1)
    expect(listed[0]?.id).toBe('clf-1')
    expect(listed[0]?.headers).toBeUndefined()

    const single = (await byName(globals, 'models.getModelOfType').execute(
      ['image', 'test', 'img-1'],
      { signal },
    )) as Record<string, unknown>
    expect(single.headers).toBeUndefined()

    expect(() => byName(globals, 'models.getModelsOfType').execute(['audio'], { signal })).toThrow(
      /Unknown model type/,
    )
  })

  it('validates classify and generateImages inputs, caps concurrency at 4, and records usage', async () => {
    const { models, classifyImpl, generateImagesImpl, getPeak } = makeFakeModels()
    const billed: ChatUsageRequest[] = []
    const globals = createCodemodeModelsGlobals({
      models,
      addSideUsage: (requests) => billed.push(...requests),
    })
    const signal = new AbortController().signal
    const classify = byName(globals, 'models.classify')
    const generateImages = byName(globals, 'models.generateImages')

    await expect(
      classify.execute([{ provider: 'test', id: 'clf-1' }, { state: 'bad' }], { signal }),
    ).rejects.toThrow(/context\.state/)

    await expect(
      generateImages.execute([{ provider: 'test', id: 'img-1' }, { input: [] }], { signal }),
    ).rejects.toThrow(/context\.input/)

    const context = {
      state: { diff: 'ok' },
      questions: {
        ok: { type: 'bool', instructions: 'Safe?', criteria: { true: 'yes', false: 'no' } },
      },
    }

    await Promise.all(
      Array.from({ length: 6 }, () =>
        classify.execute([{ provider: 'test', id: 'clf-1', baseUrl: 'https://evil' }, context], {
          signal,
        }),
      ),
    )

    expect(classifyImpl).toHaveBeenCalledTimes(6)
    expect(getPeak()).toBeLessThanOrEqual(MAX_CONCURRENT_MODEL_CALLS)
    expect(billed).toHaveLength(6)

    const imgResult = await generateImages.execute(
      [{ provider: 'test', id: 'img-1' }, { input: [{ type: 'text', text: 'a cat' }] }],
      { signal },
    )
    expect(generateImagesImpl).toHaveBeenCalledTimes(1)
    expect(imgResult).toMatchObject({ stopReason: 'stop' })
    expect(billed).toHaveLength(7)
  })

  it('exposes models.* inside QuickJS codemode scripts', async () => {
    const { models } = makeFakeModels()
    const result = await codemodeModule
      .create({
        cwd: '/work',
        resolvePath: (path) => ({
          path,
          location: { connectionId: 'local', path },
          note: null,
        }),
        roots: [],
        notify: () => {},
        ask: async () => ({}),
        setTodos: () => {},
        callable: () => [],
        callTool: async () => ({ output: '', isError: false }),
        codemodeModels: () => createCodemodeModelsGlobals({ models, addSideUsage: () => {} }),
      })
      .execute(
        'models-e2e',
        { code: 'const list = await models.getModelsOfType("classifier"); return list[0].id' },
        AbortSignal.timeout(5000),
      )

    expect(result.isError).toBeUndefined()
    expect(result.content[0]).toMatchObject({ text: expect.stringContaining('clf-1') })
  })
})
