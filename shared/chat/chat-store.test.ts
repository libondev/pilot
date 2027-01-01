import type { ChatPart, ChatUsage } from './chat.js'
import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync, utimesSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { afterAll, expect, it } from 'vite-plus/test'
import { AppError } from '../core/app-error.js'
import { setDataDirForTest } from '../storage/json-file.js'

const home = mkdtempSync(join(tmpdir(), 'pilot-chat-store-'))
const owner = 'test-instance'
setDataDirForTest(home)

const { hasDraftImages, readDraftImages, writeDraftImages } = await import('./draft-images.js')
const { wireCompactionOf } = await import('./chat-wire.js')
const { chatDatabase, closeChatDatabase } = await import('./chat-db.js')
const { chatHistoryPageChars, chatHistoryPageRawChars, defaultChatContainerId, messageMetaOf } =
  await import('./chat.js')
const { switchReplyVariant } = await import('./chat-variant-store.js')
const { updateSessionCompaction } = await import('./chat-compaction-store.js')
const { assertSessionIdle, recoverInterruptedRuns, registerInstance, unregisterInstance } =
  await import('./chat-lease.js')
const {
  addChatContainer,
  addChatContainerRoot,
  addMessageUsage,
  addSessionUsage,
  applyCodemodeStoreWrites,
  autoTitleChatSession,
  beginRegenerateRun,
  beginContinueRun,
  beginRun,
  childSessionIdsOf,
  deleteChatSession,
  duplicateSession,
  finishRun,
  maxCodemodeStoreKeys,
  maxCodemodeStoreValueBytes,
  pruneChatDrafts,
  listChatSessions,
  listChildSessions,
  readChatDraft,
  readChatMessagesBefore,
  readChatSession,
  readChatSessionView,
  readChatToolCalls,
  readCodemodeStore,
  listChatUsageRows,
  readMessageImage,
  readReplyTranscript,
  readSessionTitleAuto,
  readToolImages,
  removeChatContainerRoot,
  renameChatSession,
  replaceToolImages,
  saveChatDraft,
  saveReplyParts,
  saveReplyTranscript,
  startSession,
} = await import('./chat-store.js')

afterAll(() => {
  closeChatDatabase()
  setDataDirForTest(undefined)
  rmSync(home, { recursive: true, force: true })
})

const start = () => {
  const id = randomUUID()

  startSession({
    id,
    containerId: defaultChatContainerId,
    model: { providerId: 'test', modelId: 'test' },
    effort: 'off',
    prompt: 'Fix the login redirect',
    runId: randomUUID(),
    owner,
    replyId: randomUUID(),
  })

  return id
}

const usageSession = (usage: ChatUsage) => {
  const id = randomUUID()
  const runId = randomUUID()
  const replyId = randomUUID()
  startSession({
    id,
    containerId: defaultChatContainerId,
    model: { providerId: 'test', modelId: 'test' },
    effort: 'off',
    prompt: 'Hello',
    runId,
    owner,
    replyId,
  })
  finishRun({
    runId,
    owner,
    outcome: 'done',
    parts: [{ id: randomUUID(), type: 'text', text: 'Hello' }],
    usage,
  })
  return { id, replyId }
}

it('pages finished messages older than the loaded window', () => {
  const { id } = usageSession({
    input: 1,
    output: 1,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 2,
  })
  const insert = chatDatabase().prepare(
    `insert into messages (id, session_id, seq, role, created_at, parts, shown_len, toc_preview, image_count, tool_call_count)
     values (?, ?, ?, 'user', ?, ?, ?, ?, ?, ?)`,
  )
  const fill = 'x'.repeat(chatHistoryPageChars + 10)

  for (const [seq, text] of [
    [3, fill],
    [4, fill],
  ] as const) {
    const parts: ChatPart[] = [{ id: randomUUID(), type: 'text', text }]

    if (seq === 4) {
      parts.push({ id: randomUUID(), type: 'tool', name: 'read', input: '{}' })
    }

    const meta = messageMetaOf('user', parts)

    insert.run(
      randomUUID(),
      id,
      seq,
      new Date().toISOString(),
      JSON.stringify(parts),
      meta.shownLen,
      meta.tocPreview,
      meta.imageCount,
      meta.toolCallCount,
    )
  }

  const newest = readChatMessagesBefore(id, 5)
  expect(newest.messages.map((message) => message.seq)).toEqual([4])
  expect(newest.hasEarlier).toBe(true)

  const middle = readChatMessagesBefore(id, 4)
  expect(middle.messages.map((message) => message.seq)).toEqual([3])
  expect(middle.hasEarlier).toBe(true)

  const first = readChatMessagesBefore(id, 3)
  expect(first.messages.map((message) => message.seq)).toEqual([1, 2])
  expect(first.hasEarlier).toBe(false)
  expect(readChatMessagesBefore(id, 1)).toEqual({ messages: [], hasEarlier: false })

  const view = readChatSessionView(id)
  expect(view?.history.entries.map((entry) => entry.seq)).toEqual([1, 2, 3, 4])
  expect(view?.history.hasEarlier).toBe(true)
  expect(view?.session.messages.map((message) => message.seq)).toEqual([4])
  expect(readChatToolCalls(id)).toBe(1)

  const prompts = view?.history.entries.filter((entry) => entry.role === 'user')
  expect(prompts?.map((entry) => entry.prompt?.images)).toEqual([0, 0, 0])
  expect(prompts?.[0].prompt?.text).toBe('Hello')
  expect(prompts?.[1].prompt?.text).toBe(`${'x'.repeat(120)}…`)
})

it('keeps enough messages in a page when folded tool output is large', () => {
  const { id } = usageSession({ input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2 })
  const insert = chatDatabase().prepare(
    `insert into messages (id, session_id, seq, role, created_at, parts, shown_len, toc_preview, image_count, tool_call_count)
     values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
  const heavyParts: ChatPart[] = [
    { id: 't', type: 'text', text: 'ok' },
    { id: 'o', type: 'tool', name: 'bash', input: '{}', output: 'x'.repeat(200_000) },
  ]
  const questionParts: ChatPart[] = [{ id: 'u', type: 'text', text: 'next' }]
  const heavy = JSON.stringify(heavyParts)
  const question = JSON.stringify(questionParts)
  const heavyMeta = messageMetaOf('assistant', heavyParts)
  const questionMeta = messageMetaOf('user', questionParts)

  for (const seq of [3, 4, 5, 6]) {
    const role = seq % 2 === 1 ? 'user' : 'assistant'
    const meta = role === 'user' ? questionMeta : heavyMeta

    insert.run(
      randomUUID(),
      id,
      seq,
      role,
      new Date().toISOString(),
      role === 'user' ? question : heavy,
      meta.shownLen,
      meta.tocPreview,
      meta.imageCount,
      meta.toolCallCount,
    )
  }

  const view = readChatSessionView(id)
  expect(view?.session.messages.map((message) => message.seq)).toEqual([1, 2, 3, 4, 5, 6])
  expect(view?.history.hasEarlier).toBe(false)
})

it('caps pages by raw payload size while keeping history entries and paging cleanly', () => {
  const { id } = usageSession({ input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2 })
  const insert = chatDatabase().prepare(
    `insert into messages (id, session_id, seq, role, created_at, parts, shown_len, toc_preview, image_count, tool_call_count)
     values (?, ?, ?, 'assistant', ?, ?, ?, ?, ?, ?)`,
  )
  const outputSize = Math.floor(chatHistoryPageRawChars / 2) + 10_000
  const heavyParts: ChatPart[] = [
    { id: 't', type: 'text', text: 'ok' },
    { id: 'o', type: 'tool', name: 'bash', input: '{}', output: 'x'.repeat(outputSize) },
  ]
  const heavy = JSON.stringify(heavyParts)
  const meta = messageMetaOf('assistant', heavyParts)

  for (const seq of [3, 4, 5]) {
    insert.run(
      randomUUID(),
      id,
      seq,
      new Date().toISOString(),
      heavy,
      meta.shownLen,
      meta.tocPreview,
      meta.imageCount,
      meta.toolCallCount,
    )
  }

  const view = readChatSessionView(id)
  expect(view?.history.entries.map((entry) => entry.seq)).toEqual([1, 2, 3, 4, 5])
  expect(view?.history.hasEarlier).toBe(true)
  expect(view?.session.messages.map((message) => message.seq)).toEqual([5])

  const before5 = readChatMessagesBefore(id, 5)
  expect(before5.messages.map((message) => message.seq)).toEqual([4])
  expect(before5.hasEarlier).toBe(true)

  const before4 = readChatMessagesBefore(id, 4)
  expect(before4.messages.map((message) => message.seq)).toEqual([1, 2, 3])
  expect(before4.hasEarlier).toBe(false)
})

it('preserves messages from fromSeq onward while keeping default view paged', () => {
  const { id } = usageSession({ input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2 })
  const insert = chatDatabase().prepare(
    `insert into messages (id, session_id, seq, role, created_at, parts, shown_len, toc_preview, image_count, tool_call_count)
     values (?, ?, ?, 'user', ?, ?, ?, ?, ?, ?)`,
  )
  const fill = 'x'.repeat(chatHistoryPageChars + 10)

  for (const seq of [3, 4, 5]) {
    const parts: ChatPart[] = [{ id: randomUUID(), type: 'text', text: fill }]
    const meta = messageMetaOf('user', parts)

    insert.run(
      randomUUID(),
      id,
      seq,
      new Date().toISOString(),
      JSON.stringify(parts),
      meta.shownLen,
      meta.tocPreview,
      meta.imageCount,
      meta.toolCallCount,
    )
  }

  const defaultView = readChatSessionView(id)
  expect(defaultView?.session.messages.map((message) => message.seq)).toEqual([5])
  expect(defaultView?.history.hasEarlier).toBe(true)

  const fromThree = readChatSessionView(id, { fromSeq: 3 })
  expect(fromThree?.session.messages.map((message) => message.seq)).toEqual([3, 4, 5])
  expect(fromThree?.history.hasEarlier).toBe(true)

  const fromOne = readChatSessionView(id, { fromSeq: 1 })
  expect(fromOne?.session.messages.map((message) => message.seq)).toEqual([1, 2, 3, 4, 5])
  expect(fromOne?.history.hasEarlier).toBe(false)

  const pastEnd = readChatSessionView(id, { fromSeq: 99 })
  expect(pastEnd?.session.messages.map((message) => message.seq)).toEqual([5])
  expect(pastEnd?.history.hasEarlier).toBe(true)
})

it('includes the oversized reply before a short trailing prompt on initial load', () => {
  const { id } = usageSession({ input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2 })
  const insert = chatDatabase().prepare(
    `insert into messages (id, session_id, seq, role, created_at, parts, shown_len, toc_preview, image_count, tool_call_count)
     values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
  const oversizedParts: ChatPart[] = [
    { id: 't', type: 'text', text: 'done' },
    {
      id: 'o',
      type: 'tool',
      name: 'bash',
      input: '{}',
      output: 'x'.repeat(chatHistoryPageRawChars + 100_000),
    },
  ]
  const shortParts: ChatPart[] = [{ id: 'u', type: 'text', text: '继续' }]
  const oversizedMeta = messageMetaOf('assistant', oversizedParts)
  const shortMeta = messageMetaOf('user', shortParts)

  insert.run(
    randomUUID(),
    id,
    3,
    'assistant',
    new Date().toISOString(),
    JSON.stringify(oversizedParts),
    oversizedMeta.shownLen,
    oversizedMeta.tocPreview,
    oversizedMeta.imageCount,
    oversizedMeta.toolCallCount,
  )
  insert.run(
    randomUUID(),
    id,
    4,
    'user',
    new Date().toISOString(),
    JSON.stringify(shortParts),
    shortMeta.shownLen,
    shortMeta.tocPreview,
    shortMeta.imageCount,
    shortMeta.toolCallCount,
  )

  const view = readChatSessionView(id)
  expect(view?.session.messages.map((message) => message.seq)).toEqual([3, 4])
  expect(view?.history.hasEarlier).toBe(true)
})

it('pages backward across multiple cursor batches and sets hasEarlier accurately', () => {
  const { id } = usageSession({ input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2 })
  const insert = chatDatabase().prepare(
    `insert into messages (id, session_id, seq, role, created_at, parts, shown_len, toc_preview, image_count, tool_call_count)
     values (?, ?, ?, 'user', ?, ?, ?, ?, ?, ?)`,
  )
  const text = 'x'.repeat(500)
  const fillParts = (textValue: string): ChatPart[] => [
    { id: randomUUID(), type: 'text', text: textValue },
  ]
  const fillMeta = messageMetaOf('user', fillParts(text))

  for (let seq = 3; seq <= 140; seq += 1) {
    const parts = fillParts(text)

    insert.run(
      randomUUID(),
      id,
      seq,
      new Date().toISOString(),
      JSON.stringify(parts),
      fillMeta.shownLen,
      fillMeta.tocPreview,
      fillMeta.imageCount,
      fillMeta.toolCallCount,
    )
  }

  const page1 = readChatMessagesBefore(id, 141)
  expect(page1.hasEarlier).toBe(true)
  expect(page1.messages.at(-1)?.seq).toBe(140)
  expect(page1.messages.length).toBeGreaterThan(64)

  const page2 = readChatMessagesBefore(id, page1.messages[0]!.seq)
  expect(page2.hasEarlier).toBe(false)
  expect(page2.messages[0]?.seq).toBe(1)
  expect(page2.messages.at(-1)?.seq).toBe(page1.messages[0]!.seq - 1)
})

it('prices replies from their complete totals', () => {
  const usage = { input: 10, output: 5, cacheRead: 3, cacheWrite: 2, totalTokens: 20 }
  const current = usageSession({ ...usage, totals: { ...usage, input: 30 } })
  const rows = listChatUsageRows()

  expect(rows.find((row) => row.id === current.id)?.values).toEqual({
    input: 30,
    output: 5,
    cacheRead: 3,
    cacheWrite: 2,
  })
})

const usageFor = (id: string) => listChatUsageRows().filter((row) => row.id === id)

it('counts every generated answer once across switches and excludes inherited versions in a fork', () => {
  const first = {
    input: 100,
    output: 20,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 120,
    totals: { input: 100, output: 20, cacheRead: 0, cacheWrite: 0 },
  }
  const second = { input: 10, output: 2, cacheRead: 0, cacheWrite: 0, totalTokens: 12 }
  const { id, replyId } = usageSession(first)
  const regenerate = (sessionId: string) => {
    const runId = randomUUID()
    beginRegenerateRun({ sessionId, runId, owner })
    finishRun({
      runId,
      owner,
      outcome: 'done',
      usage: { ...second, totals: second },
      parts: [{ type: 'text', text: 'Again', id: randomUUID() }],
    })
  }

  regenerate(id)
  const inputs = () =>
    usageFor(id)
      .map((row) => row.values.input)
      .sort((a, b) => a - b)
  expect(inputs()).toEqual([10, 100])
  switchReplyVariant({ sessionId: id, messageId: replyId, direction: -1 })
  expect(inputs()).toEqual([10, 100])
  const { id: fork, origins } = duplicateSession({ sourceId: id, newId: randomUUID() })
  expect(usageFor(fork)).toEqual([])
  const copied = readChatSession(fork)!.messages.at(-1)!
  expect(copied.usage?.input).toBe(100)
  expect(origins.get(copied.id)).toBe(readChatSession(id)!.messages.at(-1)!.id)
  switchReplyVariant({ sessionId: fork, messageId: copied.id, direction: 1 })
  expect(usageFor(fork)).toEqual([])
  regenerate(fork)
  expect(usageFor(fork).map((row) => row.values.input)).toEqual([10])
  expect(inputs()).toEqual([10, 100])
})

it('records session-level side usage separately from replies', () => {
  const { id } = usageSession({
    input: 10,
    output: 5,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 15,
  })
  const usedAt = '2026-12-02T10:00:00.000Z'
  const request = {
    input: 40,
    output: 8,
    cacheRead: 2,
    cacheWrite: 1,
    totalTokens: 51,
    model: { providerId: 'side', modelId: 'helper' },
    usedAt,
  }

  expect(addSessionUsage(id, request)).toBe(true)
  expect(addSessionUsage(randomUUID(), request)).toBe(false)

  const session = readChatSession(id)

  expect(session?.sideUsage).toEqual({
    input: 40,
    output: 8,
    cacheRead: 2,
    cacheWrite: 1,
    requests: [request],
  })
  expect(usageFor(id).filter((row) => row.model.modelId === 'helper')).toEqual([
    {
      id,
      containerId: defaultChatContainerId,
      archived: false,
      createdAt: session!.createdAt,
      updatedAt: session!.updatedAt,
      title: session!.title,
      model: { providerId: 'side', modelId: 'helper' },
      usedAt,
      values: { input: 40, output: 8, cacheRead: 2, cacheWrite: 1 },
    },
  ])
})

it('bills only new requests when continuing or redrawing a copied reply', () => {
  const first = { input: 100, output: 20, cacheRead: 4, cacheWrite: 3, totalTokens: 127 }
  const { id } = usageSession({ ...first, totals: { ...first, requests: [first] } })
  const { id: fork } = duplicateSession({ sourceId: id, newId: randomUUID() })
  chatDatabase()
    .prepare("update messages set stopped = 1 where session_id = ? and role = 'assistant'")
    .run(fork)
  const runId = randomUUID()
  const { replyId } = beginContinueRun({ sessionId: fork, runId, owner })
  const next = { input: 12, output: 5, cacheRead: 3, cacheWrite: 1, totalTokens: 21 }
  finishRun({
    runId,
    owner,
    outcome: 'done',
    parts: [{ type: 'text', text: 'Continued', id: randomUUID() }],
    usage: {
      ...next,
      totals: { input: 112, output: 25, cacheRead: 7, cacheWrite: 4, requests: [first, next] },
    },
  })
  const redraw = { ...next, model: { providerId: 'image', modelId: 'paint' } }
  addMessageUsage(replyId, redraw)
  expect(usageFor(fork).map((row) => row.values)).toEqual([
    {
      input: 24,
      output: 10,
      cacheRead: 6,
      cacheWrite: 2,
      requests: [next, redraw],
    },
  ])
  const { id: nested } = duplicateSession({ sourceId: fork, newId: randomUUID() })
  expect(usageFor(nested)).toEqual([])
})

it('replaces a generated picture everywhere it is referenced', () => {
  const runId = randomUUID()
  const replyId = randomUUID()

  startSession({
    id: randomUUID(),
    containerId: defaultChatContainerId,
    model: { providerId: 'test', modelId: 'test' },
    effort: 'off',
    prompt: 'Draw a cat',
    runId,
    owner,
    replyId,
  })

  const partId = randomUUID()
  const imageId = randomUUID()
  const before = Buffer.from('first').toString('base64')
  const after = Buffer.from('second').toString('base64')

  saveReplyParts(runId, [
    {
      id: partId,
      type: 'tool',
      name: 'generate_image',
      input: JSON.stringify({ prompt: 'a cat' }),
      output: 'Generated 1 image.',
      images: [{ id: imageId, mimeType: 'image/png', data: before }],
    },
  ])
  saveReplyTranscript(
    runId,
    JSON.stringify([
      {
        message: {
          role: 'toolResult',
          toolCallId: partId,
          toolName: 'generate_image',
          content: [
            { type: 'text', text: 'Generated 1 image.' },
            { type: 'image', partId: imageId, mimeType: 'image/png' },
          ],
          isError: false,
          timestamp: Date.now(),
        },
        images: [imageId],
      },
    ]),
  )

  expect(readToolImages(replyId, partId)?.images[0]?.id).toBe(imageId)

  const replaced = replaceToolImages(replyId, partId, [{ mimeType: 'image/webp', data: after }])
  const nextId = replaced?.images[0]?.id

  expect(nextId).toBeTruthy()
  expect(nextId).not.toBe(imageId)
  expect(readMessageImage(replyId, nextId ?? '')).toEqual({
    mimeType: 'image/webp',
    data: after,
  })
  expect(readMessageImage(replyId, imageId)).toBeUndefined()

  // The next request replays the transcript, so its copy has to name the new picture too
  const transcript = readReplyTranscript(runId) ?? ''

  expect(transcript).toContain(nextId ?? 'missing')
  expect(transcript).not.toContain(imageId)
})

it('adds a regeneration to the reply its picture belongs to', () => {
  const sessionId = randomUUID()
  const runId = randomUUID()
  const replyId = randomUUID()

  startSession({
    id: sessionId,
    containerId: defaultChatContainerId,
    model: { providerId: 'test', modelId: 'test' },
    effort: 'off',
    prompt: 'Draw a cat',
    runId,
    owner,
    replyId,
  })
  finishRun({
    runId,
    owner,
    outcome: 'done',
    read: true,
    parts: [{ id: randomUUID(), type: 'text', text: 'Generated 1 image.' }],
    usage: {
      input: 100,
      output: 20,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 120,
      totals: { input: 100, output: 20, cacheRead: 0, cacheWrite: 0 },
    },
  })

  expect(
    addMessageUsage(replyId, {
      input: 10,
      output: 40,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 50,
      imageOutput: 40,
      model: { providerId: 'images', modelId: 'drawer' },
    }),
  ).toBe(true)

  const usage = readChatSession(sessionId)?.messages.find(
    (message) => message.id === replyId,
  )?.usage

  expect(usage?.totals?.input).toBe(110)
  expect(usage?.totals?.output).toBe(60)
  expect(usage?.totals?.imageOutput).toBe(40)
  expect(usage?.totals?.requests?.at(-1)?.model).toEqual({
    providerId: 'images',
    modelId: 'drawer',
  })
  // The columns still describe the conversation's own last request
  expect(usage?.input).toBe(100)
})

it('marks the title written from the first prompt as replaceable', () => {
  const id = start()
  const session = readChatSession(id)

  expect(session?.title).toBe('Fix the login redirect')
  expect(session?.titleAuto).toBe(true)
  expect(readSessionTitleAuto(id)).toBe(true)
})

it('replaces a generated title only while it is still ours', () => {
  const id = start()

  expect(autoTitleChatSession(id, 'Login redirect fix')).toBe(true)
  expect(readChatSession(id)?.title).toBe('Login redirect fix')
  expect(readChatSession(id)?.titleAuto).toBe(false)
  expect(readSessionTitleAuto(id)).toBe(false)

  renameChatSession(id, 'Mine')

  expect(readSessionTitleAuto(id)).toBe(false)
  expect(autoTitleChatSession(id, 'Another title')).toBe(false)
  expect(readChatSession(id)?.title).toBe('Mine')
})

it('round-trips a summary chain and refuses to move the point back', () => {
  const id = start()
  const chain = {
    segments: [
      {
        summary: 'Earliest facts.',
        coveredSeq: 2,
        createdAt: '2026-01-01T00:00:00.000Z',
        tools: [],
      },
      { summary: 'Later work.', coveredSeq: 4, createdAt: '2026-01-02T00:00:00.000Z', tools: [] },
    ],
    compactedSeq: 4,
    compactedAt: '2026-01-02T00:00:00.000Z',
    estimatedTokens: 1200,
  }

  expect(updateSessionCompaction(id, chain)).toBe(true)
  expect(readChatSession(id)?.compaction).toEqual(chain)

  // A second compaction that started from a stale read must not overwrite the newer chain
  expect(updateSessionCompaction(id, { ...chain, compactedSeq: 2 })).toBe(false)
  expect(readChatSession(id)?.compaction).toEqual(chain)
})

it('keeps workspace roots in the database and refuses to drop the last one', () => {
  const container = addChatContainer({
    kind: 'workspace',
    name: 'Test workspace',
    roots: [{ id: 'one', connectionId: 'local', path: join(home, 'one'), name: null }],
    file: join(home, 'test.code-workspace'),
  })

  const added = addChatContainerRoot(container.id, {
    id: 'two',
    connectionId: 'local',
    path: join(home, 'two'),
    name: null,
  })

  expect(added.roots.map((root) => root.path)).toEqual([join(home, 'one'), join(home, 'two')])
  // A folder already listed is not duplicated
  expect(
    addChatContainerRoot(container.id, {
      id: 'two',
      connectionId: 'local',
      path: join(home, 'two'),
      name: null,
    }).roots,
  ).toHaveLength(2)

  const removed = removeChatContainerRoot(container.id, 0)

  expect(removed.roots.map((root) => root.path)).toEqual([join(home, 'two')])
  expect(() => removeChatContainerRoot(container.id, 0)).toThrow()
})

it('turns a folder container into a workspace when another folder joins it, and back', () => {
  const folder = join(home, 'converted-one')
  const container = addChatContainer({
    kind: 'folder',
    name: 'Converted',
    roots: [{ id: 'one', connectionId: 'local', path: folder, name: null }],
    file: null,
  })

  const added = addChatContainerRoot(container.id, {
    id: 'two',
    connectionId: 'local',
    path: join(home, 'converted-two'),
    name: null,
  })

  expect(added.kind).toBe('workspace')

  const removed = removeChatContainerRoot(container.id, 1)

  expect(removed.kind).toBe('folder')
  expect(removed.roots.map((root) => root.path)).toEqual([folder])
})

it('refills the roots of a workspace file stored with none when it is imported again', () => {
  const file = join(home, 'reimport.code-workspace')
  const empty = addChatContainer({ kind: 'workspace', name: 'Reimport', roots: [], file })

  expect(empty.available).toBe(false)

  const filled = addChatContainer({
    kind: 'workspace',
    name: 'Reimport',
    roots: [{ id: 'one', connectionId: 'local', path: join(home, 'one'), name: null }],
    file,
  })

  expect(filled.id).toBe(empty.id)
  expect(filled.roots.map((root) => root.path)).toEqual([join(home, 'one')])
})

it('moves a stored draft to the workspace it was saved under last', () => {
  const id = randomUUID()
  const container = addChatContainer({
    kind: 'folder',
    name: 'Draft target',
    roots: [
      { id: 'draft-target', connectionId: 'local', path: join(home, 'draft-target'), name: null },
    ],
    file: null,
  })

  saveChatDraft(id, '<p>kept</p>', defaultChatContainerId)
  saveChatDraft(id, '<p>kept</p>', container.id)

  expect(readChatDraft(id)).toMatchObject({ containerId: container.id, html: '<p>kept</p>' })
})

it('lists the conversation with the latest activity first', () => {
  const active = start()
  const older = start()
  const newer = start()
  const stamp = (id: string, createdAt: string, updatedAt: string) => {
    chatDatabase()
      .prepare('update sessions set created_at = ?, updated_at = ? where id = ?')
      .run(createdAt, updatedAt, id)
  }

  stamp(active, '2020-01-01T00:00:00.000Z', '2020-01-03T00:00:00.000Z')
  stamp(older, '2020-01-02T00:00:00.000Z', '2020-01-02T00:00:00.000Z')
  stamp(newer, '2020-01-03T00:00:00.000Z', '2020-01-02T00:00:00.000Z')

  const ids = new Set<string>([active, older, newer])
  const ordered = listChatSessions().filter((session) => ids.has(session.id))

  expect(ordered.map((session) => session.id)).toEqual([active, newer, older])
})

it('keeps old attachments while a draft is active and prunes abandoned images', async () => {
  const active = randomUUID()
  const abandoned = randomUUID()
  const image = { id: randomUUID(), mimeType: 'image/png' as const, data: 'YQ==' }
  const old = new Date(Date.now() - 31 * 86400000)

  for (const id of [active, abandoned]) {
    writeDraftImages(id, [image])
    utimesSync(join(home, 'drafts', id), old, old)
  }

  saveChatDraft(active, 'Still editing', defaultChatContainerId)
  pruneChatDrafts()

  expect(await readDraftImages(active)).toEqual([image])
  expect(await readDraftImages(abandoned)).toEqual([])
})

// --- instances sharing the database -----------------------------------------------------------------

const startWith = (runOwner: string) => {
  const id = randomUUID()
  const runId = randomUUID()
  const replyId = randomUUID()

  startSession({
    id,
    containerId: defaultChatContainerId,
    model: { providerId: 'test', modelId: 'test' },
    effort: 'off',
    prompt: 'Draw a cat',
    runId,
    owner: runOwner,
    replyId,
  })

  return { id, runId, replyId }
}

const replyRow = (messageId: string) =>
  chatDatabase()
    .prepare('select finished, interrupted from messages where id = ?')
    .get(messageId) as { finished: number; interrupted: number } | undefined

const leaseRow = (runId: string) =>
  chatDatabase().prepare('select owner, ended_at from runs where id = ?').get(runId) as
    | { owner: string; ended_at: string | null }
    | undefined

const errorOf = (work: () => unknown) => {
  try {
    work()

    return undefined
  } catch (error) {
    return error
  }
}

it('leaves a live instance’s run alone when another instance recovers at startup', () => {
  const live = randomUUID()
  const other = randomUUID()
  registerInstance(live, process.pid)
  registerInstance(other, process.pid)

  try {
    const { id, runId, replyId } = startWith(live)

    expect(recoverInterruptedRuns()).not.toContain(id)
    expect(replyRow(replyId)).toEqual({ finished: 0, interrupted: 0 })
    expect(leaseRow(runId)).toEqual({ owner: live, ended_at: null })
  } finally {
    unregisterInstance(live)
    unregisterInstance(other)
  }
})

it('recovers an open run whose owner has exited, stopped heartbeating, or was never registered', () => {
  const crashed = startWith(randomUUID())

  expect(recoverInterruptedRuns()).toContain(crashed.id)
  expect(replyRow(crashed.replyId)).toEqual({ finished: 1, interrupted: 1 })
  expect(leaseRow(crashed.runId)).toBeUndefined()

  const exited = randomUUID()
  const child = spawnSync(process.execPath, ['-e', '0'])
  registerInstance(exited, child.pid ?? 0)
  const exitedRun = startWith(exited)

  expect(recoverInterruptedRuns()).toContain(exitedRun.id)
  expect(replyRow(exitedRun.replyId)).toEqual({ finished: 1, interrupted: 1 })

  const stalled = randomUUID()
  registerInstance(stalled, process.pid)
  try {
    const run = startWith(stalled)
    chatDatabase()
      .prepare('update instances set heartbeat_at = ? where id = ?')
      .run(new Date(Date.now() - 10 * 60 * 1000).toISOString(), stalled)

    expect(recoverInterruptedRuns()).toContain(run.id)
    expect(replyRow(run.replyId)).toEqual({ finished: 1, interrupted: 1 })
    expect(leaseRow(run.runId)).toBeUndefined()
  } finally {
    unregisterInstance(stalled)
  }
})

it('lets an interrupted reply be continued once its dead run is settled', () => {
  const dead = randomUUID()
  const { id, replyId } = startWith(dead)

  expect(() => assertSessionIdle(id)).not.toThrow()
  expect(replyRow(replyId)).toEqual({ finished: 1, interrupted: 1 })

  const runId = randomUUID()
  const continued = beginContinueRun({ sessionId: id, runId, owner })

  expect(continued.replyId).toBe(replyId)
  expect(leaseRow(runId)).toMatchObject({ owner, ended_at: null })
  expect(
    chatDatabase()
      .prepare('select finished, error, stopped, interrupted from messages where id = ?')
      .get(replyId),
  ).toEqual({ finished: 0, error: null, stopped: 0, interrupted: 0 })
})

it('refuses to continue a reply that finished normally', () => {
  const { id, runId } = startWith(owner)

  finishRun({
    runId,
    owner,
    outcome: 'done',
    parts: [{ id: randomUUID(), type: 'text', text: 'done' }],
  })

  const refused = errorOf(() =>
    beginContinueRun({ sessionId: id, runId: randomUUID(), owner }),
  ) as AppError

  expect(refused.code).toBe('chat.continueMissingReply')
})

it('continues an errored or stopped reply and clears the ending flags', () => {
  for (const outcome of ['error', 'aborted'] as const) {
    const { id, runId, replyId } = startWith(owner)

    finishRun({
      runId,
      owner,
      outcome,
      parts: [{ id: randomUUID(), type: 'text', text: 'half' }],
      ...(outcome === 'error' ? { error: 'provider failed' } : {}),
    })

    beginContinueRun({ sessionId: id, runId: randomUUID(), owner })

    expect(
      chatDatabase()
        .prepare('select finished, error, stopped, interrupted from messages where id = ?')
        .get(replyId),
    ).toEqual({ finished: 0, error: null, stopped: 0, interrupted: 0 })
  }
})

it('refuses to regenerate a reply that ended abnormally', () => {
  for (const outcome of ['error', 'aborted'] as const) {
    const { id, runId } = startWith(owner)

    finishRun({
      runId,
      owner,
      outcome,
      parts: [{ id: randomUUID(), type: 'text', text: 'half' }],
      ...(outcome === 'error' ? { error: 'provider failed' } : {}),
    })

    const refused = errorOf(() =>
      beginRegenerateRun({ sessionId: id, runId: randomUUID(), owner }),
    ) as AppError

    expect(refused.code).toBe('chat.regenerateIncomplete')
  }

  const { id, runId } = startWith(owner)

  finishRun({
    runId,
    owner,
    outcome: 'done',
    truncated: true,
    parts: [{ id: randomUUID(), type: 'text', text: 'cut off' }],
  })

  const refused = errorOf(() =>
    beginRegenerateRun({ sessionId: id, runId: randomUUID(), owner }),
  ) as AppError

  expect(refused.code).toBe('chat.regenerateIncomplete')
})

it('continues a reply cut at the output limit and clears the truncation flag', () => {
  const { id, runId, replyId } = startWith(owner)

  finishRun({
    runId,
    owner,
    outcome: 'done',
    truncated: true,
    parts: [{ id: randomUUID(), type: 'text', text: 'cut off' }],
  })

  expect(
    chatDatabase().prepare('select truncated from messages where id = ?').get(replyId),
  ).toEqual({ truncated: 1 })

  beginContinueRun({ sessionId: id, runId: randomUUID(), owner })

  expect(
    chatDatabase().prepare('select finished, truncated from messages where id = ?').get(replyId),
  ).toEqual({ finished: 0, truncated: 0 })
})

it('refuses a prompt, rollback or context refresh while another instance runs the session', () => {
  const live = randomUUID()
  const other = randomUUID()
  registerInstance(live, process.pid)
  registerInstance(other, process.pid)

  try {
    const { id, runId, replyId } = startWith(live)
    const busy = errorOf(() =>
      beginRun({
        sessionId: id,
        runId: randomUUID(),
        owner: other,
        replyId: randomUUID(),
        prompt: 'Second',
      }),
    )

    expect(busy).toBeInstanceOf(AppError)
    expect((busy as AppError).code).toBe('chat.busy')
    expect(
      errorOf(() => switchReplyVariant({ sessionId: id, messageId: replyId, direction: 1 })),
    ).toBeInstanceOf(AppError)
    expect(errorOf(() => assertSessionIdle(id))).toBeInstanceOf(AppError)
    expect(replyRow(replyId)).toEqual({ finished: 0, interrupted: 0 })
    expect(leaseRow(runId)).toEqual({ owner: live, ended_at: null })
  } finally {
    unregisterInstance(live)
    unregisterInstance(other)
  }
})

it('takes over a dead instance’s run when the next prompt starts', () => {
  const next = randomUUID()
  registerInstance(next, process.pid)

  try {
    const old = startWith(randomUUID())
    const runId = randomUUID()
    const replyId = randomUUID()

    beginRun({ sessionId: old.id, runId, owner: next, replyId, prompt: 'Next' })

    expect(replyRow(old.replyId)).toEqual({ finished: 1, interrupted: 1 })
    expect(leaseRow(old.runId)).toBeUndefined()
    expect(leaseRow(runId)).toEqual({ owner: next, ended_at: null })
    expect(replyRow(replyId)).toEqual({ finished: 0, interrupted: 0 })
  } finally {
    unregisterInstance(next)
  }
})

it('ignores a finish from an instance whose lease another took over', () => {
  const reclaimed = randomUUID()
  const taker = randomUUID()
  registerInstance(taker, process.pid)

  try {
    const old = startWith(reclaimed)
    const runId = randomUUID()
    const replyId = randomUUID()
    beginRun({ sessionId: old.id, runId, owner: taker, replyId, prompt: 'Next' })

    finishRun({
      runId: old.runId,
      owner: reclaimed,
      outcome: 'done',
      parts: [{ id: randomUUID(), type: 'text', text: 'late' }],
    })

    expect(replyRow(old.replyId)).toEqual({ finished: 1, interrupted: 1 })
    expect(leaseRow(runId)?.ended_at).toBeNull()
    expect(replyRow(replyId)).toEqual({ finished: 0, interrupted: 0 })
  } finally {
    unregisterInstance(taker)
  }
})

it('prunes settled leases only for dead instances so post-finish writes still land', () => {
  const live = randomUUID()
  registerInstance(live, process.pid)

  try {
    const liveRun = startWith(live)
    finishRun({
      runId: liveRun.runId,
      owner: live,
      outcome: 'done',
      parts: [{ id: randomUUID(), type: 'text', text: 'First' }],
    })

    const deadOwner = randomUUID()
    const deadRun = startWith(deadOwner)
    finishRun({
      runId: deadRun.runId,
      owner: deadOwner,
      outcome: 'done',
      parts: [{ id: randomUUID(), type: 'text', text: 'Dead' }],
    })

    recoverInterruptedRuns()

    expect(leaseRow(liveRun.runId)).toBeDefined()
    expect(leaseRow(deadRun.runId)).toBeUndefined()

    const later = [{ id: randomUUID(), type: 'text' as const, text: 'Later' }]
    saveReplyParts(liveRun.runId, later)
    expect(readChatSession(liveRun.id)?.messages.at(-1)?.content).toBe('Later')
    saveReplyParts(deadRun.runId, later)
    expect(readChatSession(deadRun.id)?.messages.at(-1)?.content).toBe('Dead')
  } finally {
    unregisterInstance(live)
  }
})

it('reuses a folder container regardless of root ids', () => {
  const path = join(home, 'same-folder')
  const first = addChatContainer({
    kind: 'folder',
    name: 'Same',
    roots: [{ id: 'first-id', connectionId: 'local', path, name: null }],
    file: null,
  })
  const second = addChatContainer({
    kind: 'folder',
    name: 'Same again',
    roots: [{ id: 'second-id', connectionId: 'local', path, name: null }],
    file: null,
  })

  expect(second.id).toBe(first.id)
})

it('refuses to mix connections in one workspace', () => {
  const container = addChatContainer({
    kind: 'workspace',
    name: 'Mixed',
    roots: [{ id: 'local-root', connectionId: 'local', path: join(home, 'mixed'), name: null }],
    file: join(home, 'mixed.code-workspace'),
  })

  expect(() =>
    addChatContainerRoot(container.id, {
      id: 'wsl-root',
      connectionId: 'wsl-ubuntu',
      path: '/home/dev/project',
      name: null,
    }),
  ).toThrow()
})

it('persists, forks, cascades, and bounds codemode_store entries', () => {
  const id = randomUUID()
  const forkId = randomUUID()

  startSession({
    id,
    containerId: defaultChatContainerId,
    model: { providerId: 'test', modelId: 'm' },
    effort: 'off',
    prompt: 'kv test',
    runId: randomUUID(),
    owner,
    replyId: randomUUID(),
  })

  applyCodemodeStoreWrites(id, {
    set: { files: ['a.ts', 'b.ts'], count: 2, temp: true },
    delete: [],
  })
  expect(readCodemodeStore(id)).toEqual({ files: ['a.ts', 'b.ts'], count: 2, temp: true })

  duplicateSession({ sourceId: id, newId: forkId })
  expect(readCodemodeStore(forkId)).toEqual({ files: ['a.ts', 'b.ts'], count: 2, temp: true })

  applyCodemodeStoreWrites(id, { set: { count: 3 }, delete: ['temp'] })
  expect(readCodemodeStore(id)).toEqual({ files: ['a.ts', 'b.ts'], count: 3 })
  expect(readCodemodeStore(forkId)).toEqual({ files: ['a.ts', 'b.ts'], count: 2, temp: true })

  expect(() =>
    applyCodemodeStoreWrites(id, {
      set: { big: 'x'.repeat(maxCodemodeStoreValueBytes + 1) },
      delete: [],
    }),
  ).toThrow(/exceeds/)

  const tooMany: Record<string, number> = {}

  for (let i = 0; i <= maxCodemodeStoreKeys; i += 1) {
    tooMany[`k${i}`] = i
  }

  expect(() => applyCodemodeStoreWrites(id, { set: tooMany, delete: [] })).toThrow(/at most/)

  deleteChatSession(id, owner)
  expect(readCodemodeStore(id)).toEqual({})
  deleteChatSession(forkId, owner)
})

it('stores child subagent sessions apart from the main list and cascades deletes', () => {
  const parentId = randomUUID()
  const childId = randomUUID()
  const deadOwner = 'dead-subagent-owner'

  startSession({
    id: parentId,
    containerId: defaultChatContainerId,
    model: { providerId: 'test', modelId: 'm' },
    effort: 'off',
    prompt: 'parent task',
    runId: randomUUID(),
    owner,
    replyId: randomUUID(),
  })
  startSession({
    id: childId,
    containerId: defaultChatContainerId,
    agentId: 'explore',
    squadId: 'dev-team',
    parentSessionId: parentId,
    parentToolCallId: 'call-delegate-1',
    subagentName: 'Explore',
    subagentRole: 'Search codebase',
    title: '[Explore] inspect store',
    systemPrompt: 'explore prompt',
    toolNames: ['read', 'grep'],
    model: { providerId: 'test', modelId: 'm' },
    effort: 'off',
    prompt: 'child task',
    runId: randomUUID(),
    owner: deadOwner,
    replyId: randomUUID(),
  })

  expect(listChatSessions().map((entry) => entry.id)).toContain(parentId)
  expect(listChatSessions().map((entry) => entry.id)).not.toContain(childId)
  expect(childSessionIdsOf(parentId)).toEqual([childId])
  expect(listChildSessions(parentId)).toEqual([
    expect.objectContaining({
      id: childId,
      parentSessionId: parentId,
      parentToolCallId: 'call-delegate-1',
      agentId: 'explore',
      agentName: 'Explore',
      role: 'Search codebase',
      model: { providerId: 'test', modelId: 'm' },
      title: '[Explore] inspect store',
    }),
  ])
  expect(readChatSession(childId)).toMatchObject({
    parentSessionId: parentId,
    parentToolCallId: 'call-delegate-1',
    agentId: 'explore',
    squadId: 'dev-team',
    subagentName: 'Explore',
    subagentRole: 'Search codebase',
    title: '[Explore] inspect store',
  })

  // Crash recovery marks abandoned child runs as interrupted like top-level runs.
  registerInstance(deadOwner, 999_999_999)
  recoverInterruptedRuns()
  expect(listChildSessions(parentId)[0]?.runStatus).toBe('interrupted')
  unregisterInstance(deadOwner)

  deleteChatSession(parentId, owner)
  expect(readChatSession(childId)).toBeUndefined()
  expect(listChildSessions(parentId)).toEqual([])
})

it('stores agent reference parts on a started session and a follow-up prompt', () => {
  const id = randomUUID()
  const runId = randomUUID()
  const usage = { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2 }

  startSession({
    id,
    containerId: defaultChatContainerId,
    model: { providerId: 'test', modelId: 'test' },
    effort: 'off',
    prompt: 'Start with the worker',
    agentRefs: [{ agentId: 'worker', name: 'Worker' }],
    runId,
    owner,
    replyId: randomUUID(),
  })

  expect(readChatSession(id)?.messages[0]?.parts).toContainEqual(
    expect.objectContaining({ type: 'agent-ref', agentId: 'worker', name: 'Worker' }),
  )

  finishRun({
    runId,
    owner,
    outcome: 'done',
    parts: [{ id: randomUUID(), type: 'text', text: 'done' }],
    usage,
  })

  const followUpRun = randomUUID()

  beginRun({
    sessionId: id,
    runId: followUpRun,
    owner,
    replyId: randomUUID(),
    prompt: 'Now ask explore',
    agentRefs: [{ agentId: 'explore', name: 'Explore' }],
  })

  expect(
    readChatSession(id)?.messages.find((message) => message.content === 'Now ask explore')?.parts,
  ).toContainEqual(
    expect.objectContaining({ type: 'agent-ref', agentId: 'explore', name: 'Explore' }),
  )

  finishRun({
    runId: followUpRun,
    owner,
    outcome: 'done',
    parts: [{ id: randomUUID(), type: 'text', text: 'done again' }],
    usage,
  })
})

it('preserves squadId, shared_notes, shared_board, and shared_tasks across export/import and duplicate, and cleans up child activity on rollback', async () => {
  const { exportChatSession, importChatSession, rollbackToPrompt } = await import('./chat-store.js')
  const {
    createSharedTask,
    listSharedBoard,
    listSharedNotes,
    listSharedTasks,
    postSharedBoard,
    writeSharedNote,
  } = await import('./shared-store.js')
  const parentId = randomUUID()
  const childId = randomUUID()
  const runId = randomUUID()
  const childRunId = randomUUID()

  startSession({
    id: parentId,
    containerId: defaultChatContainerId,
    squadId: 'dev-team',
    model: { providerId: 'test', modelId: 'm' },
    effort: 'off',
    prompt: 'build feature',
    runId,
    owner,
    replyId: randomUUID(),
  })
  writeSharedNote(parentId, {
    name: 'plan.md',
    content: 'Step 1',
    authorAgentId: 'architect',
    authorName: 'Architect',
  })
  postSharedBoard(parentId, {
    authorSessionId: parentId,
    authorName: 'Leader',
    kind: 'dispatch',
    body: 'Implement step 1',
    targetAgentId: 'worker',
    mentions: ['worker'],
  })
  postSharedBoard(parentId, {
    authorName: 'Worker',
    kind: 'result',
    body: 'step 1 done',
    files: ['src/a.ts'],
    outcome: 'completed',
  })
  postSharedBoard(parentId, {
    authorName: 'Worker',
    kind: 'update',
    body: 'stopped early',
    outcome: 'aborted',
  })
  createSharedTask(parentId, {
    title: 'Implement step 1',
    owner: 'worker',
    files: ['src/a.ts'],
  })
  startSession({
    id: childId,
    containerId: defaultChatContainerId,
    agentId: 'worker',
    squadId: 'dev-team',
    parentSessionId: parentId,
    subagentName: 'Worker',
    model: { providerId: 'test', modelId: 'm' },
    effort: 'off',
    prompt: 'implement',
    runId: childRunId,
    owner,
    replyId: randomUUID(),
  })
  finishRun({
    runId: childRunId,
    owner,
    outcome: 'done',
    parts: [{ id: randomUUID(), type: 'text', text: 'done' }],
  })
  finishRun({
    runId,
    owner,
    outcome: 'done',
    parts: [{ id: randomUUID(), type: 'text', text: 'parent done' }],
  })

  // Export/import round trip
  const archive = exportChatSession(parentId)
  expect(archive.session.squadId).toBe('dev-team')
  expect(archive.sharedNotes).toHaveLength(1)
  expect(archive.sharedBoard).toHaveLength(3)
  expect(archive.sharedBoard?.[1]).toMatchObject({ files: ['src/a.ts'], outcome: 'completed' })
  expect(archive.sharedBoard?.[2]).toMatchObject({
    kind: 'update',
    outcome: 'aborted',
  })
  expect(archive.sharedBoard?.[2]?.files).toBeUndefined()
  expect(archive.sharedTasks).toHaveLength(1)
  expect(archive.sharedTasks?.[0]).toMatchObject({
    title: 'Implement step 1',
    owner: 'worker',
    files: ['src/a.ts'],
  })

  const importedId = importChatSession(archive, 'imported')
  expect(readChatSession(importedId)?.squadId).toBe('dev-team')
  expect(listSharedNotes(importedId).map((note) => [note.name, note.content])).toEqual([
    ['plan.md', 'Step 1'],
  ])
  expect(listSharedBoard(importedId).map((entry) => entry.body)).toEqual([
    'Implement step 1',
    'step 1 done',
    'stopped early',
  ])
  expect(listSharedBoard(importedId).map((entry) => [entry.files, entry.outcome])).toEqual([
    [undefined, undefined],
    [['src/a.ts'], 'completed'],
    [undefined, 'aborted'],
  ])
  expect(listSharedTasks(importedId).map((task) => [task.title, task.owner, task.files])).toEqual([
    ['Implement step 1', 'worker', ['src/a.ts']],
  ])

  // Duplicate copies shared notes, board entries, and tasks
  const forkId = randomUUID()
  duplicateSession({ sourceId: parentId, newId: forkId })
  expect(listSharedNotes(forkId).map((note) => [note.name, note.content])).toEqual([
    ['plan.md', 'Step 1'],
  ])
  expect(listSharedBoard(forkId).map((entry) => [entry.files, entry.outcome])).toEqual([
    [undefined, undefined],
    [['src/a.ts'], 'completed'],
    [undefined, 'aborted'],
  ])
  expect(listSharedTasks(forkId).map((task) => [task.title, task.owner, task.files])).toEqual([
    ['Implement step 1', 'worker', ['src/a.ts']],
  ])

  // Rollback removes child sessions, board entries, and tasks created at/after the prompt
  const promptId = readChatSession(parentId)!.messages[0]!.id
  rollbackToPrompt({ sessionId: parentId, messageId: promptId })
  expect(listChildSessions(parentId)).toEqual([])
  expect(listSharedBoard(parentId)).toEqual([])
  expect(listSharedTasks(parentId)).toEqual([])

  deleteChatSession(parentId, owner)
  deleteChatSession(importedId, owner)
  deleteChatSession(forkId, owner)
})

it('removes only rolled-back shared_tasks and prunes dangling depends_on references', async () => {
  const { rollbackToPrompt } = await import('./chat-store.js')
  const { createSharedTask, listSharedTasks, updateSharedTask } = await import('./shared-store.js')
  const parentId = randomUUID()
  const run1 = randomUUID()
  const run2 = randomUUID()

  startSession({
    id: parentId,
    containerId: defaultChatContainerId,
    squadId: 'dev-team',
    model: { providerId: 'test', modelId: 'm' },
    effort: 'off',
    prompt: 'first prompt',
    runId: run1,
    owner,
    replyId: randomUUID(),
  })
  const firstTask = createSharedTask(parentId, { title: 'Task before rollback' }).task
  finishRun({
    runId: run1,
    owner,
    outcome: 'done',
    parts: [{ id: randomUUID(), type: 'text', text: 'first done' }],
  })

  await new Promise((resolve) => setTimeout(resolve, 10))

  beginRun({
    sessionId: parentId,
    prompt: 'second prompt',
    runId: run2,
    owner,
    replyId: randomUUID(),
  })
  const secondTask = createSharedTask(parentId, { title: 'Task after rollback' }).task
  updateSharedTask(parentId, firstTask.id, { dependsOn: [secondTask.id] })
  finishRun({
    runId: run2,
    owner,
    outcome: 'done',
    parts: [{ id: randomUUID(), type: 'text', text: 'second done' }],
  })

  const messages = readChatSession(parentId)!.messages
  const secondPrompt = messages.find(
    (message) => message.role === 'user' && message.content === 'second prompt',
  )!
  rollbackToPrompt({ sessionId: parentId, messageId: secondPrompt.id })

  const remaining = listSharedTasks(parentId)
  expect(remaining).toHaveLength(1)
  expect(remaining[0]!.id).toBe(firstTask.id)
  expect(remaining[0]!.dependsOn).toBeUndefined()

  deleteChatSession(parentId, owner)
})

it('keeps the prompt update position in a fork and drops it with the turn a cut removed', async () => {
  const { savePromptState, readPromptUpdate } = await import('./prompt-updates.js')
  const { rollbackToPrompt } = await import('./chat-store.js')
  const { id } = usageSession({
    input: 1,
    output: 1,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 2,
  })
  const messages = readChatSession(id)!.messages
  const seq = Math.max(...messages.map((message) => message.seq))
  const inputs = {
    custom: 'c1',
    agent: 'a1',
    instructions: 'i1',
    skills: 's1',
    toolGuidelines: 't1',
    deferredTools: 'd1',
    unavailableTools: 'u1',
    delegation: 'del1',
    subagentContext: 'sub1',
  }

  savePromptState(id, inputs, '<context-update>changed</context-update>', seq)

  const copy = randomUUID()

  duplicateSession({ sourceId: id, newId: copy })

  expect(readPromptUpdate(copy)).toEqual({ text: '<context-update>changed</context-update>', seq })

  const cut = randomUUID()

  duplicateSession({ sourceId: id, newId: cut, untilSeq: seq - 1 })

  expect(readPromptUpdate(cut)).toBeNull()

  rollbackToPrompt({ sessionId: id, messageId: messages[0]!.id })

  expect(readPromptUpdate(id)).toBeNull()
})

it('strips compaction segment tool declarations and keeps toolsTokens', () => {
  const wired = wireCompactionOf({
    compactedSeq: 4,
    compactedAt: '2026-12-01T00:00:00.000Z',
    estimatedTokens: 1200,
    segments: [
      {
        summary: 'older facts',
        coveredSeq: 4,
        createdAt: '2026-12-01T00:00:00.000Z',
        tools: [
          {
            name: 'read',
            description: 'Read a file from disk',
            parameters: { type: 'object', properties: { path: { type: 'string' } } } as never,
          },
        ],
      },
    ],
  })

  expect(wired?.segments[0]?.tools).toBeUndefined()
  expect(wired?.segments[0]?.toolsTokens).toBeGreaterThan(0)
  expect(wireCompactionOf(undefined)).toBeUndefined()
})

it('checks draft images asynchronously', async () => {
  const id = randomUUID()

  expect(await hasDraftImages(id)).toBe(false)
  writeDraftImages(id, [
    { id: 'img-1', mimeType: 'image/png', data: Buffer.from('png').toString('base64') },
  ])
  expect(await hasDraftImages(id)).toBe(true)
  writeDraftImages(id, [])
  expect(await hasDraftImages(id)).toBe(false)
})
