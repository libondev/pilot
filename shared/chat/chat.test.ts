import type { ChatPart } from './chat.js'
import { describe, expect, it } from 'vite-plus/test'
import { parseChatParts, parseChatUsageTotals, replyCostOf, usageCostOf } from './chat.js'

/**
 * A reply is stored as JSON and read back through `parseChatParts`, which drops anything it does not
 * recognize. Every part type that can be stored has to survive that round trip, or the run shows a
 * line the next open silently loses.
 */
describe('parseChatParts', () => {
  const parts: ChatPart[] = [
    { id: 'p1', type: 'text', text: 'done', displayText: 'shown' },
    { id: 'p2', type: 'thinking', text: 'considering', durationMs: 120 },
    {
      id: 'p3',
      type: 'tool',
      name: 'read',
      input: '{"path":"src/main.ts"}',
      output: 'const x = 1',
      durationMs: 12,
    },
    { id: 'p4', type: 'notice', code: 'imageOmitted', count: 2 },
    {
      id: 'p5',
      type: 'notice',
      code: 'hookMessage',
      message: 'a hook asked for attention',
      translation: { key: 'chat.hookNotice.background', params: { reason: 'lint' } },
    },
    { id: 'p6', type: 'suggestions', items: [{ label: 'Continue', text: 'Keep going' }] },
  ]

  it('keeps every stored part, including both notice kinds', () => {
    const read = parseChatParts(JSON.stringify(parts))

    expect(read).toEqual(parts)
  })

  it('drops a part it cannot recognize instead of failing the whole reply', () => {
    const read = parseChatParts(
      JSON.stringify([...parts, { id: 'bad', type: 'notice', code: 'unknown' }, { id: 7 }]),
    )

    expect(read).toEqual(parts)
  })
})

/** Image output is part of `output`, so a rate of its own only moves tokens between the two prices. */
describe('usageCostOf', () => {
  const usage = { input: 0, output: 100, cacheRead: 0, cacheWrite: 0 }
  const rates = { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 }

  it('prices every output token as text without an image rate', () => {
    expect(usageCostOf({ ...usage, imageOutput: 40 }, rates)).toBeCloseTo((100 * 2) / 1_000_000)
  })

  it('takes the image tokens out of the text price when a rate exists', () => {
    expect(usageCostOf({ ...usage, imageOutput: 40 }, { ...rates, imageOutput: 10 })).toBeCloseTo(
      (60 * 2 + 40 * 10) / 1_000_000,
    )
  })

  it('charges all output at the image rate when the provider reports no split', () => {
    expect(usageCostOf(usage, { ...rates, imageOutput: 10 })).toBeCloseTo((100 * 10) / 1_000_000)
  })
})

/** A tool's model call is billed, but at its own model's rates: the reply's own split stays intact. */
describe('replyCostOf', () => {
  const chatRates = { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 }
  const imageRates = { input: 5, output: 50, cacheRead: 0, cacheWrite: 0, imageOutput: 50 }
  const ratesOf = (model: { providerId: string }) =>
    model.providerId === 'images' ? imageRates : chatRates

  it('prices a tool call at the model it names', () => {
    const cost = replyCostOf(
      {
        input: 110,
        output: 50,
        cacheRead: 0,
        cacheWrite: 0,
        requests: [
          { input: 100, output: 10, cacheRead: 0, cacheWrite: 0, totalTokens: 110 },
          {
            input: 10,
            output: 40,
            cacheRead: 0,
            cacheWrite: 0,
            imageOutput: 40,
            totalTokens: 50,
            model: { providerId: 'images', modelId: 'drawer' },
          },
        ],
      },
      chatRates,
      ratesOf,
    )

    expect(cost).toBeCloseTo((100 * 1 + 10 * 2 + 10 * 5 + 40 * 50) / 1_000_000)
  })

  it('reads rows written before calls carried a model as the reply model', () => {
    const cost = replyCostOf(
      { input: 100, output: 50, cacheRead: 0, cacheWrite: 0 },
      chatRates,
      ratesOf,
    )

    expect(cost).toBeCloseTo((100 * 1 + 50 * 2) / 1_000_000)
  })
})

describe('parseChatUsageTotals', () => {
  it('keeps the image split and each call model through a round trip', () => {
    const totals = {
      input: 110,
      output: 50,
      cacheRead: 0,
      cacheWrite: 0,
      imageOutput: 40,
      requests: [
        {
          input: 10,
          output: 40,
          cacheRead: 0,
          cacheWrite: 0,
          imageOutput: 40,
          totalTokens: 50,
          model: { providerId: 'images', modelId: 'drawer' },
        },
      ],
    }

    expect(parseChatUsageTotals(JSON.stringify(totals))).toEqual(totals)
  })
})
