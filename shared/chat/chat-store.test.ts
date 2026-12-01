import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, expect, it } from 'vite-plus/test'

const home = mkdtempSync(join(tmpdir(), 'pilot-chat-store-'))
process.env.PILOT_HOME = home

const { closeChatDatabase } = await import('./chat-db.js')
const { defaultChatContainerId } = await import('./chat.js')
const {
  addMessageUsage,
  autoTitleChatSession,
  finishRun,
  readChatSession,
  readMessageImage,
  readReplyTranscript,
  readSessionTitleAuto,
  readToolImages,
  renameChatSession,
  replaceToolImages,
  saveReplyParts,
  saveReplyTranscript,
  startSession,
} = await import('./chat-store.js')

afterAll(() => {
  closeChatDatabase()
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
