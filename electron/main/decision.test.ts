import type { ClassifierModel, Models } from '@earendil-works/pi-ai'
import { describe, expect, it, vi } from 'vite-plus/test'
import { decisionModelOf, runDecision } from './decision.js'
import { decisionModule } from './tools/decision.js'

const makeModel = (provider: string, id: string): ClassifierModel<'pi-decision'> => ({
  id,
  name: id,
  type: 'classifier',
  api: 'pi-decision',
  provider,
  baseUrl: 'https://decision.test',
  input: ['text'],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  contextWindow: 32_000,
})

const makeFakeModels = (
  list: ClassifierModel<'pi-decision'>[],
  classify = vi.fn(async (model: ClassifierModel<'pi-decision'>) => ({
    api: model.api,
    provider: model.provider,
    model: model.id,
    stopReason: 'stop' as const,
    timestamp: 0,
    answers: {
      route: {
        type: 'choice' as const,
        choice: 'bug',
        confidence: 0.92,
        probabilities: { bug: 0.92, feat: 0.08 },
      },
      severity: {
        type: 'score' as const,
        score: 2.5,
        confidence: 0.8,
      },
      urgent: {
        type: 'bool' as const,
        probability: 0.95,
      },
    },
    usage: {
      input: 100,
      output: 10,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 110,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
  })),
) => {
  const models = {
    getModelsOfType: (type: string) => (type === 'classifier' ? list : []),
    getModelOfType: (type: string, provider: string, id: string) =>
      type === 'classifier'
        ? list.find((entry) => entry.provider === provider && entry.id === id)
        : undefined,
    classify,
  } as unknown as Models

  return { models, classify }
}

const sampleContext = {
  state: { title: 'Crash on login' },
  questions: {
    route: {
      type: 'choice' as const,
      instructions: 'Classify issue',
      criteria: { bug: 'Defect', feat: 'New feature' },
    },
    severity: {
      type: 'score' as const,
      instructions: 'Rate severity',
      criteria: ['low', 'medium', 'high', 'critical'],
    },
    urgent: {
      type: 'bool' as const,
      instructions: 'Is this urgent?',
      criteria: { true: 'Needs immediate fix', false: 'Can wait' },
    },
  },
}

describe('decision service', () => {
  it('selects explicit, then stored, then first available classifier model', () => {
    const first = makeModel('p1', 'd1')
    const second = makeModel('p2', 'd2')
    const { models } = makeFakeModels([first, second])

    expect(decisionModelOf(models)).toBe(first)
    expect(decisionModelOf(models, 'p2/d2')).toBe(second)
    expect(decisionModelOf(models, 'missing/model')).toBe(first)
    expect(decisionModelOf(models, 'p2/d2', { providerId: 'p1', modelId: 'd1' })).toBe(first)
    expect(
      decisionModelOf(models, 'p2/d2', { providerId: 'missing', modelId: 'x' }),
    ).toBeUndefined()
  })

  it('returns answers and billing request from runDecision', async () => {
    const first = makeModel('p1', 'd1')
    const { models, classify } = makeFakeModels([first])

    const result = await runDecision(models, sampleContext, {
      temperature: 0.7,
      sessionId: 'sess-1',
    })

    expect(classify).toHaveBeenCalledTimes(1)
    expect(result.model).toEqual({ providerId: 'p1', modelId: 'd1' })
    expect(result.answers.route).toMatchObject({ type: 'choice', choice: 'bug' })
    expect(result.request).toEqual({
      input: 100,
      output: 10,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 110,
      model: { providerId: 'p1', modelId: 'd1' },
    })
  })

  it('throws clear errors when missing, errored, or aborted', async () => {
    const empty = makeFakeModels([])
    await expect(runDecision(empty.models, sampleContext)).rejects.toThrow(
      /no decision model is set up/,
    )

    const model = makeModel('p1', 'd1')
    const errored = makeFakeModels(
      [model],
      vi.fn(async () => ({
        api: model.api,
        provider: model.provider,
        model: model.id,
        answers: {},
        stopReason: 'error' as const,
        errorMessage: 'bad request',
        timestamp: 0,
      })) as never,
    )
    await expect(runDecision(errored.models, sampleContext)).rejects.toThrow(/p1\/d1: bad request/)

    const aborted = makeFakeModels(
      [model],
      vi.fn(async () => ({
        api: model.api,
        provider: model.provider,
        model: model.id,
        answers: {},
        stopReason: 'aborted' as const,
        timestamp: 0,
      })) as never,
    )
    await expect(runDecision(aborted.models, sampleContext)).rejects.toMatchObject({
      name: 'AbortError',
    })
  })
})

describe('decision tool', () => {
  it('reports when decision models are unavailable', async () => {
    const tool = decisionModule.create({
      cwd: '/work',
      resolvePath: (path) => ({ path, location: { connectionId: 'local', path }, note: null }),
      roots: [],
      notify: () => {},
      ask: async () => ({}),
      setTodos: () => {},
    })

    const result = await tool.execute('c1', sampleContext, AbortSignal.timeout(1000))
    expect(result.isError).toBe(true)
  })

  it('formats choice, score, and bool answers alongside structuredContent', async () => {
    const { models } = makeFakeModels([makeModel('p1', 'd1')])
    const decide = vi.fn((ctx, opts) => runDecision(models, ctx, opts))
    const tool = decisionModule.create({
      cwd: '/work',
      resolvePath: (path) => ({ path, location: { connectionId: 'local', path }, note: null }),
      roots: [],
      notify: () => {},
      ask: async () => ({}),
      setTodos: () => {},
      decide,
    })

    const result = await tool.execute('c2', sampleContext, AbortSignal.timeout(1000))
    expect(result.isError).toBeUndefined()
    const text = result.content[0]?.type === 'text' ? result.content[0].text : ''
    expect(text).toContain('Decision (p1/d1):')
    expect(text).toContain('- route: bug (confidence 92.0%; bug: 92.0%, feat: 8.0%)')
    expect(text).toContain('- severity: score 2.50 (confidence 80.0%)')
    expect(text).toContain('- urgent: true (probability 95.0%)')
    expect(result.structuredContent).toMatchObject({
      model: 'p1/d1',
      answers: {
        route: { choice: 'bug' },
        severity: { score: 2.5 },
        urgent: { probability: 0.95 },
      },
    })
  })
})
