import type { ChatUsage } from './chat.js'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync, utimesSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, expect, it } from 'vite-plus/test'
import { setDataDirForTest } from '../storage/json-file.js'

const home = mkdtempSync(join(tmpdir(), 'pilot-chat-store-'))
setDataDirForTest(home)

const { readDraftImages, writeDraftImages } = await import('./draft-images.js')
const { chatDatabase, closeChatDatabase } = await import('./chat-db.js')
const { defaultChatContainerId } = await import('./chat.js')
const {
  addChatContainer,
  clearSessionFrozenContext,
  readSessionAgentTools,
  readSessionSystemPrompt,
  readSessionToolNames,
  updateSessionAgentTools,
  updateSessionSystemPrompt,
  updateSessionToolNames,
  addChatContainerRoot,
  addMessageUsage,
  autoTitleChatSession,
  beginRegenerateRun,
  beginContinueRun,
  duplicateSession,
  switchReplyVariant,
  finishRun,
  pruneChatDrafts,
  listChatSessions,
  readChatDraft,
  readChatSession,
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
  updateSessionCompaction,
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
    replyId,
  })
  finishRun({
    runId,
    outcome: 'done',
    parts: [{ id: randomUUID(), type: 'text', text: 'Hello' }],
    usage,
  })
  return { id, replyId }
}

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
    beginRegenerateRun({ sessionId, runId })
    finishRun({
      runId,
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
  const fork = duplicateSession({ sourceId: id, newId: randomUUID() })
  expect(usageFor(fork)).toEqual([])
  const copied = readChatSession(fork)!.messages.at(-1)!
  expect(copied.usage?.input).toBe(100)
  switchReplyVariant({ sessionId: fork, messageId: copied.id, direction: 1 })
  expect(usageFor(fork)).toEqual([])
  regenerate(fork)
  expect(usageFor(fork).map((row) => row.values.input)).toEqual([10])
  expect(inputs()).toEqual([10, 100])
})

it('bills only new requests when continuing or redrawing a copied reply', () => {
  const first = { input: 100, output: 20, cacheRead: 4, cacheWrite: 3, totalTokens: 127 }
  const { id } = usageSession({ ...first, totals: { ...first, requests: [first] } })
  const fork = duplicateSession({ sourceId: id, newId: randomUUID() })
  const runId = randomUUID()
  const { replyId } = beginContinueRun({ sessionId: fork, runId })
  const next = { input: 12, output: 5, cacheRead: 3, cacheWrite: 1, totalTokens: 21 }
  finishRun({
    runId,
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
  const nested = duplicateSession({ sourceId: fork, newId: randomUUID() })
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
    replyId,
  })
  finishRun({
    runId,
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
      { summary: 'Earliest facts.', coveredSeq: 2, createdAt: '2026-01-01T00:00:00.000Z' },
      { summary: 'Later work.', coveredSeq: 4, createdAt: '2026-01-02T00:00:00.000Z' },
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
    roots: [{ path: join(home, 'one'), name: null }],
    file: join(home, 'test.code-workspace'),
  })

  const added = addChatContainerRoot(container.id, { path: join(home, 'two'), name: null })

  expect(added.roots.map((root) => root.path)).toEqual([join(home, 'one'), join(home, 'two')])
  // A folder already listed is not duplicated
  expect(
    addChatContainerRoot(container.id, { path: join(home, 'two'), name: null }).roots,
  ).toHaveLength(2)

  const removed = removeChatContainerRoot(container.id, 0)

  expect(removed.roots.map((root) => root.path)).toEqual([join(home, 'two')])
  expect(() => removeChatContainerRoot(container.id, 0)).toThrow()
})

it('refills the roots of a workspace file stored with none when it is imported again', () => {
  const file = join(home, 'reimport.code-workspace')
  const empty = addChatContainer({ kind: 'workspace', name: 'Reimport', roots: [], file })

  expect(empty.available).toBe(false)

  const filled = addChatContainer({
    kind: 'workspace',
    name: 'Reimport',
    roots: [{ path: join(home, 'one'), name: null }],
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
    roots: [{ path: join(home, 'draft-target'), name: null }],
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

it('clearSessionFrozenContext nulls every frozen column so the next run rebuilds', () => {
  const id = start()

  updateSessionSystemPrompt(id, 'frozen prompt', 'stamp-1')
  updateSessionToolNames(id, ['read', 'bash'])
  updateSessionAgentTools(id, {
    modes: { bash: 'always' },
    allow: ['read'],
  })

  expect(readSessionSystemPrompt(id)).toBe('frozen prompt')
  expect(readSessionToolNames(id)).toEqual(['read', 'bash'])
  expect(readSessionAgentTools(id)).not.toBeNull()

  clearSessionFrozenContext(id)

  expect(readSessionSystemPrompt(id)).toBeNull()
  expect(readSessionToolNames(id)).toBeNull()
  expect(readSessionAgentTools(id)).toBeNull()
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
