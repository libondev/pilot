import type { ContextBudget } from './chat-budget.js'
import type { ChatCompactionSegment, ChatContextCompaction } from './chat.js'
import { describe, expect, it } from 'vite-plus/test'
import { chainAfter, chainTokensOf, summaryMessage, summaryPlanOf } from './compaction-chain.js'

const segmentOf = (summary: string, coveredSeq: number): ChatCompactionSegment => ({
  summary,
  coveredSeq,
  createdAt: '2026-01-01T00:00:00.000Z',
  tools: [],
})

const chainOf = (...segments: ChatCompactionSegment[]): ChatContextCompaction => ({
  segments,
  compactedSeq: segments.at(-1)?.coveredSeq ?? 0,
  compactedAt: segments.at(-1)?.createdAt ?? '',
  estimatedTokens: 0,
})

const budgetOf = (summaryBudget: number, summaryLimit: number): ContextBudget => ({
  contextWindow: 200_000,
  maxTokens: 8192,
  inputBudget: 190_000,
  summaryBudget,
  summaryLimit,
  trigger: 152_000,
  target: 114_000,
  minReduction: 19_000,
})

describe('summaryMessage', () => {
  it('keeps every segment, oldest first, in one history message', () => {
    const text = summaryMessage(chainOf(segmentOf('first', 10), segmentOf('second', 20))).content

    expect(typeof text).toBe('string')

    const history = text as string

    expect(history.startsWith('The conversation history before this point')).toBe(true)
    expect(history.indexOf('first')).toBeLessThan(history.indexOf('second'))
  })

  it('is a function of the stored chain, so a turn resends the same bytes', () => {
    const chain = chainOf(segmentOf('first', 10))

    expect(summaryMessage(chain)).toEqual(summaryMessage(chain))
  })
})

describe('summaryPlanOf', () => {
  it('asks for the newest segment alone when there is no chain yet', () => {
    expect(summaryPlanOf(undefined, budgetOf(8000, 24_000))).toEqual({
      mode: 'append',
      summaryTokens: 8000,
    })
  })

  it('appends while the chain stays under its ceiling, paying for both', () => {
    const chain = chainOf(segmentOf('short summary', 10))
    const plan = summaryPlanOf(chain, budgetOf(8000, 24_000))

    expect(plan.mode).toBe('append')
    expect(plan.summaryTokens).toBe(chainTokensOf(chain) + 8000)
  })

  it('folds once the chain would pass its ceiling, so one summary replaces all of them', () => {
    const chain = chainOf(segmentOf('a summary that is already most of the room', 10))
    const plan = summaryPlanOf(chain, budgetOf(50, chainTokensOf(chain)))

    expect(plan.mode).toBe('fold')
    expect(plan.summaryTokens).toBe(50)
  })
})

describe('chainAfter', () => {
  it('appends without touching a stored segment, which is what keeps its bytes cached', () => {
    const first = segmentOf('first', 10)
    const chain = chainOf(first)
    const next = segmentOf('second', 20)

    const grown = chainAfter(chain, next, 'append')

    expect(grown).toHaveLength(2)
    expect(grown[0]).toBe(first)
    expect(grown[1]).toBe(next)
  })

  it('replaces the chain when a fold covered everything', () => {
    const chain = chainOf(segmentOf('first', 10), segmentOf('second', 20))
    const folded = segmentOf('all of it', 30)

    expect(chainAfter(chain, folded, 'fold')).toEqual([folded])
  })

  it('starts a chain on the first compaction', () => {
    const first = segmentOf('first', 10)

    expect(chainAfter(undefined, first, 'append')).toEqual([first])
  })
})
