import type { ClassifierContext, ClassifierModel } from '@earendil-works/pi-ai'
import { describe, expect, it, vi } from 'vite-plus/test'
import { googleDecisionsApi } from './google-decisions.js'

const makeModel = (): ClassifierModel<'google-decisions'> => ({
  id: 'models/gemini-decision-1',
  name: 'Gemini Decision 1',
  type: 'classifier',
  api: 'google-decisions',
  provider: 'google',
  baseUrl: 'https://generativelanguage.googleapis.com/v1beta/',
  input: ['text', 'image'],
  cost: { input: 1, output: 0, cacheRead: 0.25, cacheWrite: 0 },
  contextWindow: 128_000,
})

const sampleContext: ClassifierContext = {
  state: { message: 'I was charged twice. Please refund.' },
  questions: {
    refund: {
      type: 'bool',
      instructions: 'Is this a refund request?',
      criteria: {
        true: 'Customer asks for a refund',
        false: 'Other inquiry',
      },
    },
    category: {
      type: 'choice',
      instructions: 'Pick category',
      criteria: {
        billing: 'Payment or refund',
        bug: 'Product defect',
      },
    },
    urgency: {
      type: 'score',
      instructions: 'Rate urgency',
      criteria: ['low', 'medium', 'high'],
    },
  },
}

describe('googleDecisionsApi', () => {
  it('posts Gemini Decisions payload with x-goog-api-key and maps noul/choice/score answers + usage', async () => {
    const fetchMock = vi.fn(
      async (_url: string | URL | Request, _init?: RequestInit) =>
        new Response(
          JSON.stringify({
            answers: {
              refund: { type: 'noul', noul: 0.94, confidence: 0.94 },
              category: {
                type: 'choice',
                choice: 'billing',
                probabilities: { billing: 0.91, bug: 0.09 },
                confidence: 0.91,
              },
              urgency: {
                type: 'score',
                score: 1.7,
                probabilities: { '0': 0.05, '1': 0.2, '2': 0.75 },
                legend: { '0': 'low', '1': 'medium', '2': 'high' },
                confidence: 0.75,
              },
            },
            usage: {
              total_input_tokens: 200,
              total_cached_tokens: 40,
              total_output_tokens: 0,
              total_tokens: 200,
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
    )

    const result = await googleDecisionsApi().classify(makeModel(), sampleContext, {
      apiKey: 'gm-secret',
      fetch: fetchMock as typeof fetch,
    })

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0]!
    expect(url).toBe('https://generativelanguage.googleapis.com/v1beta/decisions')
    expect((init?.headers as Record<string, string>)['x-goog-api-key']).toBe('gm-secret')

    const body = JSON.parse(String(init?.body)) as Record<string, unknown>
    expect(body.model).toBe('gemini-decision-1')
    expect(body.input).toBe(JSON.stringify(sampleContext.state))
    expect(body.questions).toEqual({
      refund: {
        type: 'noul',
        instructions: 'Is this a refund request?',
        criteria: {
          true_description: 'Customer asks for a refund',
          false_description: 'Other inquiry',
        },
      },
      category: {
        type: 'choice',
        instructions: 'Pick category',
        criteria: { billing: 'Payment or refund', bug: 'Product defect' },
      },
      urgency: {
        type: 'score',
        instructions: 'Rate urgency',
        criteria: ['low', 'medium', 'high'],
      },
    })

    expect(result.stopReason).toBe('stop')
    expect(result.answers).toEqual({
      refund: { type: 'bool', probability: 0.94 },
      category: {
        type: 'choice',
        choice: 'billing',
        probabilities: { billing: 0.91, bug: 0.09 },
        confidence: 0.91,
      },
      urgency: { type: 'score', score: 1.7, confidence: 0.75 },
    })
    expect(result.usage).toMatchObject({
      input: 200,
      cacheRead: 40,
      output: 0,
      totalTokens: 200,
    })
    expect(result.usage?.cost.total).toBeGreaterThan(0)
  })

  it('encodes image inputs as Gemini DecisionInputContent blocks', async () => {
    const fetchMock = vi.fn(
      async (_url: string | URL | Request, _init?: RequestInit) =>
        new Response(
          JSON.stringify({
            answers: { refund: { type: 'noul', noul: 0.2, confidence: 0.8 } },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
    )

    await googleDecisionsApi().classify(
      makeModel(),
      {
        state: { note: 'see screenshot' },
        images: [{ type: 'image', data: 'aW1hZ2U=', mimeType: 'image/png' }],
        questions: { refund: sampleContext.questions.refund! },
      },
      { apiKey: 'gm-secret', fetch: fetchMock as typeof fetch },
    )

    const body = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body)) as { input: unknown }
    expect(body.input).toEqual([
      { type: 'text', text: JSON.stringify({ note: 'see screenshot' }) },
      { type: 'image', data: 'aW1hZ2U=', mime_type: 'image/png' },
    ])
  })

  it('returns error on HTTP failure or prompt_feedback block and aborted on AbortSignal', async () => {
    const httpErr = await googleDecisionsApi().classify(makeModel(), sampleContext, {
      apiKey: 'gm-secret',
      fetch: (async () =>
        new Response(JSON.stringify({ error: { message: 'Invalid API key' } }), {
          status: 401,
        })) as typeof fetch,
    })
    expect(httpErr.stopReason).toBe('error')
    expect(httpErr.errorMessage).toBe('Invalid API key')

    const blocked = await googleDecisionsApi().classify(makeModel(), sampleContext, {
      apiKey: 'gm-secret',
      fetch: (async () =>
        new Response(
          JSON.stringify({
            prompt_feedback: { block_reason: 'SAFETY', block_reason_message: 'Blocked by policy' },
          }),
          { status: 200 },
        )) as typeof fetch,
    })
    expect(blocked.stopReason).toBe('error')
    expect(blocked.errorMessage).toBe('Blocked by policy')

    const controller = new AbortController()
    controller.abort()
    const aborted = await googleDecisionsApi().classify(makeModel(), sampleContext, {
      apiKey: 'gm-secret',
      signal: controller.signal,
      fetch: (async () => {
        const err = new Error('aborted')
        err.name = 'AbortError'
        throw err
      }) as typeof fetch,
    })
    expect(aborted.stopReason).toBe('aborted')
  })
})
