import type { ChatPart } from './chat.js'
import { describe, expect, it } from 'vite-plus/test'
import {
  agentRefsOf,
  historyEntryOf,
  messageMetaOf,
  messageShownSizeOf,
  maxChatImageBytes,
  outputRateOf,
  pageOfMessages,
  parseChatParts,
  parseChatUsageTotals,
  parseCompactionSegments,
  replyCostPartsOf,
  replyPredatesCompaction,
  usageCostOf,
  type ChatMessage,
} from './chat.js'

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

  it('keeps a field a newer build wrote that this one does not know', () => {
    expect(
      parseChatParts(JSON.stringify([{ id: 'p', type: 'text', text: 'x', future: { a: 1 } }])),
    ).toEqual([{ id: 'p', type: 'text', text: 'x', future: { a: 1 } }])
  })

  it('drops only the display-only field that broke, not the part that carries it', () => {
    expect(
      parseChatParts(JSON.stringify([{ id: 'p', type: 'text', text: 'x', displayText: 42 }])),
    ).toEqual([{ id: 'p', type: 'text', text: 'x' }])
    expect(
      parseChatParts(
        JSON.stringify([
          { id: 'n', type: 'notice', code: 'hookMessage', message: 'hi', translation: 42 },
        ]),
      ),
    ).toEqual([{ id: 'n', type: 'notice', code: 'hookMessage', message: 'hi' }])
  })

  it('keeps a tool environment and drops an invalid one without losing the part', () => {
    const withEnvironment = {
      id: 'p-env',
      type: 'tool',
      name: 'bash',
      input: '{"command":"go test ./..."}',
      environment: { kind: 'wsl', distro: 'Ubuntu', cwd: '/home/user/project' },
    }

    expect(parseChatParts(JSON.stringify([withEnvironment]))).toEqual([withEnvironment])
    expect(
      parseChatParts(JSON.stringify([{ ...withEnvironment, environment: { kind: 'wsl' } }])),
    ).toEqual([
      {
        id: 'p-env',
        type: 'tool',
        name: 'bash',
        input: '{"command":"go test ./..."}',
      },
    ])
  })

  it('drops a picture larger than an upload may be', () => {
    const big = 'A'.repeat(Math.ceil((maxChatImageBytes * 4) / 3) + 8)
    const part = { id: 'i', type: 'image', mimeType: 'image/png' }

    expect(parseChatParts(JSON.stringify([{ ...part, data: big }]))).toEqual([])
    expect(parseChatParts(JSON.stringify([{ ...part, data: 'AAAA' }]))).toHaveLength(1)
  })
})

/** Picture tokens are output tokens, so one output rate prices both. */
describe('usageCostOf', () => {
  const rates = { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 }

  it('prices every output token at the output rate, picture split or not', () => {
    const usage = { input: 0, output: 100, cacheRead: 0, cacheWrite: 0, imageOutput: 40 }

    expect(usageCostOf(usage, rates)).toBeCloseTo((100 * 2) / 1_000_000)
  })
})

/** A tool's model call is billed, but at its own model's rates: the reply's own split stays intact. */
describe('replyCostPartsOf', () => {
  const chatRates = { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 }
  const imageRates = { input: 5, output: 50, cacheRead: 0, cacheWrite: 0 }
  const ratesOf = (model: { providerId: string }) =>
    model.providerId === 'images' ? imageRates : chatRates

  it('prices a tool call at the model it names', () => {
    const parts = replyCostPartsOf(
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

    expect(parts.conversation + parts.tools).toBeCloseTo(
      (100 * 1 + 10 * 2 + 10 * 5 + 40 * 50) / 1_000_000,
    )
  })

  it('reads rows written before calls carried a model as the reply model', () => {
    const parts = replyCostPartsOf(
      { input: 100, output: 50, cacheRead: 0, cacheWrite: 0 },
      chatRates,
      ratesOf,
    )

    expect(parts.conversation + parts.tools).toBeCloseTo((100 * 1 + 50 * 2) / 1_000_000)
  })

  it('splits the reply own cost from the calls its tools made', () => {
    const parts = replyCostPartsOf(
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
            totalTokens: 50,
            model: { providerId: 'images', modelId: 'drawer' },
          },
        ],
      },
      chatRates,
      ratesOf,
    )

    expect(parts.conversation).toBeCloseTo((100 * 1 + 10 * 2) / 1_000_000)
    expect(parts.tools).toBeCloseTo((10 * 5 + 40 * 50) / 1_000_000)
  })
})

describe('parseChatUsageTotals', () => {
  it('keeps the image split, decode timing and each call model through a round trip', () => {
    const totals = {
      input: 110,
      output: 50,
      cacheRead: 0,
      cacheWrite: 0,
      imageOutput: 40,
      requests: [
        {
          input: 100,
          output: 10,
          cacheRead: 0,
          cacheWrite: 0,
          decodeMs: 250,
          decodeTokens: 10,
          totalTokens: 110,
        },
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

describe('outputRateOf', () => {
  const reply = (overrides: Partial<ChatMessage>): ChatMessage => ({
    id: 'm1',
    role: 'assistant',
    seq: 2,
    content: 'ok',
    createdAt: '2026-12-10T00:00:00.000Z',
    ...overrides,
  })

  it('measures true decode speed across multiple rounds without TTFT or side-agent tokens', () => {
    const rate = outputRateOf(
      reply({
        // 7 rounds with ~8s TTFT each would have reported ~25 tok/s end-to-end
        usage: {
          input: 5000,
          output: 500,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 5500,
          totals: {
            input: 25_000,
            output: 3000,
            cacheRead: 0,
            cacheWrite: 0,
            requests: [
              {
                input: 5000,
                output: 1000,
                cacheRead: 0,
                cacheWrite: 0,
                decodeMs: 10_000,
                decodeTokens: 1000,
                totalTokens: 6000,
              },
              {
                input: 10_000,
                output: 1000,
                cacheRead: 0,
                cacheWrite: 0,
                decodeMs: 10_000,
                decodeTokens: 1000,
                totalTokens: 11_000,
              },
              {
                input: 10_000,
                output: 1000,
                cacheRead: 0,
                cacheWrite: 0,
                totalTokens: 11_000,
                model: { providerId: 'sub', modelId: 'explore' },
              },
            ],
          },
        },
      }),
    )

    expect(rate).toBeCloseTo(100)
  })

  it('uses decodeTokens when unstreamed reasoning was excluded from the streamed window', () => {
    const rate = outputRateOf(
      reply({
        usage: {
          input: 1000,
          output: 1400,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 2400,
          totals: {
            input: 1000,
            output: 1400,
            cacheRead: 0,
            cacheWrite: 0,
            requests: [
              {
                input: 1000,
                output: 1400,
                cacheRead: 0,
                cacheWrite: 0,
                decodeMs: 4000,
                decodeTokens: 400,
                totalTokens: 2400,
              },
            ],
          },
        },
      }),
    )

    expect(rate).toBeCloseTo(100)
  })

  it('omits the rate when no measured decode window reaches the threshold', () => {
    const burst = outputRateOf(
      reply({
        usage: {
          input: 100,
          output: 40,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 140,
          totals: {
            input: 100,
            output: 40,
            cacheRead: 0,
            cacheWrite: 0,
            requests: [
              {
                input: 100,
                output: 40,
                cacheRead: 0,
                cacheWrite: 0,
                decodeMs: 10,
                decodeTokens: 40,
                totalTokens: 140,
              },
            ],
          },
        },
      }),
    )

    expect(burst).toBeUndefined()

    const withoutDecode = outputRateOf(
      reply({
        usage: { input: 100, output: 100, cacheRead: 0, cacheWrite: 0, totalTokens: 200 },
      }),
    )

    expect(withoutDecode).toBeUndefined()
  })
})

describe('parseCompactionSegments', () => {
  it('reads the chain a compaction stores', () => {
    const segments = [
      { summary: 'first', coveredSeq: 10, createdAt: '2026-01-01T00:00:00.000Z', tools: [] },
      { summary: 'second', coveredSeq: 30, createdAt: '2026-01-02T00:00:00.000Z', tools: [] },
    ]

    expect(parseCompactionSegments(JSON.stringify(segments))).toEqual(segments)
  })

  it('reads nothing when the record is empty or corrupt', () => {
    expect(parseCompactionSegments(null)).toBeUndefined()
    expect(parseCompactionSegments('[]')).toBeUndefined()
    expect(parseCompactionSegments(JSON.stringify([{ summary: 1 }]))).toBeUndefined()
    expect(parseCompactionSegments('Earliest facts.')).toBeUndefined()
  })
})

describe('replyPredatesCompaction', () => {
  const cut = { compactedSeq: 20, compactedAt: '2026-01-01T10:00:00.000Z' }

  it('counts a kept reply that was stored before the cut', () => {
    const stored = { seq: 22, createdAt: '2026-01-01T09:59:00.000Z' }

    expect(replyPredatesCompaction(stored, cut)).toBe(true)
  })

  it('keeps a reply that landed after the cut', () => {
    const stored = { seq: 23, createdAt: '2026-01-01T10:01:00.000Z' }

    expect(replyPredatesCompaction(stored, cut)).toBe(false)
  })

  it('counts a folded reply whatever its clock says', () => {
    const stored = { seq: 8, createdAt: '2026-01-01T10:01:00.000Z' }

    expect(replyPredatesCompaction(stored, cut)).toBe(true)
  })
})

describe('history pages', () => {
  const message = (seq: number, text: string): ChatMessage => ({
    id: `m${seq}`,
    seq,
    role: 'assistant',
    content: text,
    createdAt: '2026-01-01T10:00:00.000Z',
    parts: [{ id: `p${seq}`, type: 'text', text }],
  })

  it('keeps the newest messages within the budget and flags older ones', () => {
    const messages = [1, 2, 3, 4].map((seq) => message(seq, 'x'.repeat(40)))
    const page = pageOfMessages(messages, 500)

    expect(page.messages.map((entry) => entry.seq)).toEqual([3, 4])
    expect(page.hasEarlier).toBe(true)
  })

  it('still opens a single message larger than the whole budget', () => {
    const page = pageOfMessages([message(1, 'x'.repeat(400))], 300)

    expect(page.messages.map((entry) => entry.seq)).toEqual([1])
    expect(page.hasEarlier).toBe(false)
  })

  it('counts folded tool output only by the text it shows, up to the raw ceiling', () => {
    const toolHeavy = (seq: number, output = 450_000): ChatMessage => ({
      ...message(seq, 'ok'),
      parts: [
        { id: `t${seq}`, type: 'text', text: 'ok' },
        { id: `o${seq}`, type: 'tool', name: 'bash', input: '{}', output: 'x'.repeat(output) },
      ],
    })

    const few = [1, 2, 3, 4].map((seq) => toolHeavy(seq))
    expect(pageOfMessages(few, 1000).messages.map((entry) => entry.seq)).toEqual([1, 2, 3, 4])

    const many = [1, 2, 3, 4, 5, 6, 7, 8].map((seq) => toolHeavy(seq))
    const capped = pageOfMessages(many, 300_000)
    expect(capped.messages.map((entry) => entry.seq)).toEqual([5, 6, 7, 8])
    expect(capped.hasEarlier).toBe(true)
  })

  it('pulls the preceding oversized message onto the page after a short trailing prompt', () => {
    const toolHeavy = (seq: number): ChatMessage => ({
      ...message(seq, 'done'),
      parts: [
        { id: `t${seq}`, type: 'text', text: 'done' },
        { id: `o${seq}`, type: 'tool', name: 'bash', input: '{}', output: 'x'.repeat(2_500_000) },
      ],
    })
    const shortPrompt = message(3, '继续')

    const toolPage = pageOfMessages([toolHeavy(1), toolHeavy(2), shortPrompt])
    expect(toolPage.messages.map((entry) => entry.seq)).toEqual([2, 3])
    expect(toolPage.hasEarlier).toBe(true)

    const textPage = pageOfMessages([
      message(1, 'x'.repeat(60_000)),
      message(2, 'x'.repeat(60_000)),
      shortPrompt,
    ])
    expect(textPage.messages.map((entry) => entry.seq)).toEqual([2, 3])
    expect(textPage.hasEarlier).toBe(true)
  })

  it('does not double-count text across content and parts against the raw budget', () => {
    const messages = [1, 2].map((seq) => message(seq, 'x'.repeat(200_000)))
    const page = pageOfMessages(messages, 500_000, 450_000)

    expect(page.messages.map((entry) => entry.seq)).toEqual([1, 2])
    expect(page.hasEarlier).toBe(false)
  })

  it('keeps usage and model without copying message parts', () => {
    const entry = historyEntryOf({
      ...message(1, 'answer'),
      model: { providerId: 'p', modelId: 'm' },
      usage: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0, totalTokens: 3 },
      ttftMs: 850,
    })

    expect(entry).toMatchObject({
      id: 'm1',
      seq: 1,
      model: { providerId: 'p', modelId: 'm' },
      usage: { output: 2 },
      ttftMs: 850,
    })
    expect('parts' in entry).toBe(false)
  })

  it('gives a user question one outline line and its picture count', () => {
    const entry = historyEntryOf({
      ...message(1, 'Fix\n  the   login'),
      role: 'user',
      parts: [
        { id: 'p1', type: 'text', text: 'Fix\n  the   login' },
        { id: 'p2', type: 'image', mimeType: 'image/png' },
      ],
    })

    expect(entry.prompt).toEqual({ text: 'Fix the login', images: 1 })

    const long = historyEntryOf({ ...message(2, 'x'.repeat(200)), role: 'user' })

    expect(long.prompt?.text).toBe(`${'x'.repeat(120)}…`)

    const wakeupParts = [
      { id: 'w1', type: 'wakeup' as const },
      { id: 't1', type: 'text' as const, text: '[@Worker #2] done' },
    ]
    const wakeupEntry = historyEntryOf({
      ...message(3, '[@Worker #2] done'),
      role: 'user',
      parts: wakeupParts,
    })

    expect(wakeupEntry.prompt).toBeUndefined()
    expect(messageMetaOf('user', wakeupParts).tocPreview).toBeNull()
  })
})

describe('agent reference parts', () => {
  const agentPart = { id: 'a1', type: 'agent-ref' as const, agentId: 'worker', name: 'Worker' }
  const promptPart = {
    id: 'p1',
    type: 'prompt' as const,
    text: 'check it',
    agentRefs: [agentPart],
  }

  it('keeps valid agent-ref parts and drops invalid ones', () => {
    const read = parseChatParts(
      JSON.stringify([
        agentPart,
        { id: 'bad', type: 'agent-ref', agentId: 'has space', name: 'Bad' },
        { id: 'bad2', type: 'agent-ref', agentId: 'worker' },
      ]),
    )

    expect(read).toEqual([agentPart])
  })

  it('keeps valid agentRefs on a prompt part and rejects invalid entries', () => {
    expect(parseChatParts(JSON.stringify([promptPart]))).toEqual([promptPart])
    expect(
      parseChatParts(
        JSON.stringify([
          {
            ...promptPart,
            agentRefs: [{ id: 'x', type: 'agent-ref', agentId: '', name: 'X' }],
          },
        ]),
      ),
    ).toEqual([])
  })

  it('finds agent-ref parts and sizes them', () => {
    const message: ChatMessage = {
      id: 'm1',
      role: 'user',
      seq: 1,
      content: 'check it',
      createdAt: '2026-01-01T00:00:00Z',
      parts: [agentPart, promptPart],
    }

    expect(agentRefsOf(message)).toEqual([agentPart])
    expect(messageShownSizeOf(message)).toBeGreaterThan(128 + 'check it'.length)
  })
})

describe('changes part checkpoint provenance', () => {
  it('keeps valid sessionId and seq on file changes and rejects invalid types', () => {
    const valid = {
      id: 'changes',
      type: 'changes' as const,
      seq: 1,
      files: [
        {
          path: '/repo/a.ts',
          status: 'modified' as const,
          added: 3,
          removed: 1,
          sessionId: 'child-1',
          seq: 2,
        },
        {
          path: '/repo/b.ts',
          status: 'created' as const,
        },
      ],
    }

    expect(parseChatParts(JSON.stringify([valid]))).toEqual([valid])
    expect(
      parseChatParts(
        JSON.stringify([
          {
            ...valid,
            files: [{ path: '/repo/a.ts', status: 'modified', sessionId: 123 }],
          },
        ]),
      ),
    ).toEqual([])
    expect(
      parseChatParts(
        JSON.stringify([
          {
            ...valid,
            files: [{ path: '/repo/a.ts', status: 'modified', seq: '2' }],
          },
        ]),
      ),
    ).toEqual([])
  })
})
