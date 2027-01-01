import type { ChatImage } from '../../shared/chat/chat.js'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeEach, describe, expect, it } from 'vite-plus/test'
import { chatDatabase, closeChatDatabase } from '../../shared/chat/chat-db.js'
import { deleteChatSession, startSession } from '../../shared/chat/chat-store.js'
import { defaultChatContainerId } from '../../shared/chat/chat.js'
import { setDataDirForTest } from '../../shared/storage/json-file.js'
import {
  clearQueuedPrompts,
  enqueuePrompt,
  enqueueSteerPrompt,
  peekSteerPrompts,
  promoteQueuedPrompt,
  queuedPromptsOf,
  removeQueuedPrompt,
  removeQueuedPrompts,
  shiftQueuedPrompts,
  unshiftQueuedPrompts,
} from './chat-queue.js'

const home = mkdtempSync(join(tmpdir(), 'pilot-chat-queue-'))
setDataDirForTest(home)

afterAll(() => {
  closeChatDatabase()
  setDataDirForTest(undefined)
  rmSync(home, { recursive: true, force: true })
})

const sessionId = '11111111-1111-4111-8111-111111111111'
const owner = 'queue-test'

const image: ChatImage = { data: 'AAAA', mimeType: 'image/png', name: 'shot.png' }

const prompt = (id: string, text = id) => ({ id, text, images: [] })

/** The queue's foreign key needs the session to exist, which is the only reason a run starts here. */
const seedSession = () =>
  startSession({
    id: sessionId,
    containerId: defaultChatContainerId,
    model: { providerId: 'test', modelId: 'test' },
    effort: 'off',
    prompt: '',
    runId: randomUUID(),
    owner,
    replyId: randomUUID(),
  })

beforeEach(() => {
  // Deleting the session is what empties its queue: the rows go with it through the cascade.
  deleteChatSession(sessionId, owner)
  seedSession()
})

describe('chat queue', () => {
  it('keeps prompts in send order and hands back the front', () => {
    enqueuePrompt(sessionId, prompt('a'))
    enqueuePrompt(sessionId, prompt('b'))

    expect(queuedPromptsOf(sessionId).map((entry) => entry.id)).toEqual(['a', 'b'])
    expect(shiftQueuedPrompts(sessionId, 'one')[0]?.id).toBe('a')
    expect(queuedPromptsOf(sessionId).map((entry) => entry.id)).toEqual(['b'])
  })

  it('puts a steered prompt before what is already waiting', () => {
    enqueuePrompt(sessionId, prompt('a'))
    unshiftQueuedPrompts(sessionId, [prompt('now')])
    unshiftQueuedPrompts(sessionId, [prompt('retry')])

    expect(queuedPromptsOf(sessionId).map((entry) => entry.id)).toEqual(['retry', 'now', 'a'])
  })

  it('promotes a prompt without losing the rest of the queue and marks it as a steer', () => {
    enqueuePrompt(sessionId, prompt('a'))
    enqueuePrompt(sessionId, prompt('b'))
    enqueuePrompt(sessionId, prompt('c'))

    expect(promoteQueuedPrompt(sessionId, 'c')?.id).toBe('c')
    expect(queuedPromptsOf(sessionId).map((entry) => entry.id)).toEqual(['c', 'a', 'b'])
    expect(queuedPromptsOf(sessionId).map((entry) => entry.mode)).toEqual([
      'steer',
      'followUp',
      'followUp',
    ])
  })

  it('keeps a steered prompt marked as a steer through the queue', () => {
    enqueuePrompt(sessionId, { ...prompt('a'), mode: 'steer' })
    enqueuePrompt(sessionId, prompt('b'))

    expect(queuedPromptsOf(sessionId).map((entry) => entry.mode)).toEqual(['steer', 'followUp'])
    expect(shiftQueuedPrompts(sessionId, 'one')[0]).toMatchObject({ id: 'a', mode: 'steer' })
  })

  it('never merges internal wakeup prompts with user prompts in all mode', () => {
    enqueuePrompt(sessionId, prompt('user-1'))
    enqueuePrompt(sessionId, { ...prompt('wake-1'), internal: true })
    enqueuePrompt(sessionId, { ...prompt('wake-2'), internal: true })

    expect(queuedPromptsOf(sessionId).map((entry) => Boolean(entry.internal))).toEqual([
      false,
      true,
      true,
    ])
    expect(shiftQueuedPrompts(sessionId, 'all').map((entry) => entry.id)).toEqual(['user-1'])
    expect(shiftQueuedPrompts(sessionId, 'all').map((entry) => entry.id)).toEqual([
      'wake-1',
      'wake-2',
    ])
  })

  it('answers a removed prompt with its pictures and drops an unknown id', () => {
    enqueuePrompt(sessionId, { id: 'a', text: 'look', display: '/look', images: [image] })

    expect(removeQueuedPrompt(sessionId, 'a')).toMatchObject({ text: 'look', images: [image] })
    expect(removeQueuedPrompt(sessionId, 'a')).toBeUndefined()
    expect(queuedPromptsOf(sessionId)).toEqual([])
  })

  it('counts pictures per prompt without including bytes in the state', () => {
    enqueuePrompt(sessionId, { id: 'a', text: 'look', display: '/look', images: [image, image] })
    enqueuePrompt(sessionId, prompt('b'))

    expect(queuedPromptsOf(sessionId)).toEqual([
      { id: 'a', text: 'look', display: '/look', imageCount: 2, mode: 'followUp' },
      { id: 'b', text: 'b', imageCount: 0, mode: 'followUp' },
    ])
  })
})

describe('queued prompt persistence', () => {
  it('reads the queue back after a restart', () => {
    enqueuePrompt(sessionId, { id: 'a', text: 'look', images: [image] })
    enqueuePrompt(sessionId, prompt('b'))

    // A restart is the connection closing: the next read opens the same file.
    closeChatDatabase()

    expect(queuedPromptsOf(sessionId)).toEqual([
      { id: 'a', text: 'look', imageCount: 1, mode: 'followUp' },
      { id: 'b', text: 'b', imageCount: 0, mode: 'followUp' },
    ])
    expect(shiftQueuedPrompts(sessionId, 'one')[0]).toMatchObject({ id: 'a', images: [image] })
  })

  it('persists session references across restarts and omits count when empty', () => {
    const ref = { sessionId: '99999999-9999-4999-8999-999999999999', title: 'Earlier Plan' }

    enqueuePrompt(sessionId, { id: 'a', text: 'follow up', images: [], sessionRefs: [ref] })
    enqueuePrompt(sessionId, prompt('b'))

    closeChatDatabase()

    expect(queuedPromptsOf(sessionId)).toEqual([
      { id: 'a', text: 'follow up', imageCount: 0, sessionRefCount: 1, mode: 'followUp' },
      { id: 'b', text: 'b', imageCount: 0, mode: 'followUp' },
    ])
    expect(removeQueuedPrompt(sessionId, 'a')).toMatchObject({
      id: 'a',
      text: 'follow up',
      sessionRefs: [ref],
    })
  })

  it('persists agent references across restarts and caps merged agent refs', () => {
    const worker = { agentId: 'worker', name: 'Worker' }
    const explore = { agentId: 'explore', name: 'Explore' }

    enqueuePrompt(sessionId, { id: 'a', text: 'do it', images: [], agentRefs: [worker] })
    enqueuePrompt(sessionId, prompt('b'))

    closeChatDatabase()

    expect(queuedPromptsOf(sessionId)).toEqual([
      { id: 'a', text: 'do it', imageCount: 0, agentRefCount: 1, mode: 'followUp' },
      { id: 'b', text: 'b', imageCount: 0, mode: 'followUp' },
    ])
    expect(removeQueuedPrompt(sessionId, 'a')).toMatchObject({ agentRefs: [worker] })

    enqueuePrompt(sessionId, { id: 'c', text: 'c', images: [], agentRefs: [worker] })
    enqueuePrompt(sessionId, { id: 'd', text: 'd', images: [], agentRefs: [explore] })

    const limited = shiftQueuedPrompts(sessionId, 'all', {
      maxImages: 10,
      maxImageBytes: 1000,
      maxSessionRefs: 5,
      maxAgentRefs: 1,
    })

    expect(limited.map((entry) => entry.id)).toEqual(['b', 'c'])
    expect(queuedPromptsOf(sessionId).map((entry) => entry.id)).toEqual(['d'])
  })

  it('keeps consecutive steers in chronological order ahead of follow-ups', () => {
    enqueuePrompt(sessionId, prompt('f1'))
    enqueueSteerPrompt(sessionId, prompt('s1'))
    enqueueSteerPrompt(sessionId, prompt('s2'))
    enqueuePrompt(sessionId, prompt('f2'))

    expect(queuedPromptsOf(sessionId).map((entry) => [entry.id, entry.mode])).toEqual([
      ['s1', 'steer'],
      ['s2', 'steer'],
      ['f1', 'followUp'],
      ['f2', 'followUp'],
    ])
    expect(peekSteerPrompts(sessionId, 'one').map((entry) => entry.id)).toEqual(['s1'])
    expect(peekSteerPrompts(sessionId, 'all').map((entry) => entry.id)).toEqual(['s1', 's2'])
  })

  it('batches follow-ups in all mode while splitting at attachment limits', () => {
    const refA = { sessionId: '99999999-9999-4999-8999-999999999991', title: 'A' }
    const refB = { sessionId: '99999999-9999-4999-8999-999999999992', title: 'B' }

    enqueuePrompt(sessionId, { id: 'a', text: 'a', images: [image], sessionRefs: [refA] })
    enqueuePrompt(sessionId, { id: 'b', text: 'b', images: [image], sessionRefs: [refA] })
    enqueuePrompt(sessionId, { id: 'c', text: 'c', images: [image], sessionRefs: [refB] })

    const one = shiftQueuedPrompts(sessionId, 'one')
    expect(one.map((entry) => entry.id)).toEqual(['a'])

    unshiftQueuedPrompts(sessionId, one)
    expect(queuedPromptsOf(sessionId).map((entry) => entry.id)).toEqual(['a', 'b', 'c'])

    const imageLimited = shiftQueuedPrompts(sessionId, 'all', {
      maxImages: 2,
      maxImageBytes: 1000,
      maxSessionRefs: 5,
      maxAgentRefs: 8,
    })
    expect(imageLimited.map((entry) => entry.id)).toEqual(['a', 'b'])
    expect(queuedPromptsOf(sessionId).map((entry) => entry.id)).toEqual(['c'])

    unshiftQueuedPrompts(sessionId, imageLimited)
    const refLimited = shiftQueuedPrompts(sessionId, 'all', {
      maxImages: 10,
      maxImageBytes: 1000,
      maxSessionRefs: 1,
      maxAgentRefs: 8,
    })
    expect(refLimited.map((entry) => entry.id)).toEqual(['a', 'b'])
    expect(queuedPromptsOf(sessionId).map((entry) => entry.id)).toEqual(['c'])

    const byteLimited = shiftQueuedPrompts(sessionId, 'all', {
      maxImages: 10,
      maxImageBytes: 1,
      maxSessionRefs: 5,
      maxAgentRefs: 8,
    })
    expect(byteLimited.map((entry) => entry.id)).toEqual(['c'])
  })

  it('removes a set of queued ids or clears the whole queue', () => {
    enqueuePrompt(sessionId, prompt('a'))
    enqueuePrompt(sessionId, prompt('b'))
    enqueuePrompt(sessionId, prompt('c'))

    expect(removeQueuedPrompts(sessionId, new Set(['a', 'c']))).toBe(2)
    expect(queuedPromptsOf(sessionId).map((entry) => entry.id)).toEqual(['b'])
    expect(clearQueuedPrompts(sessionId)).toBe(1)
    expect(queuedPromptsOf(sessionId)).toEqual([])
  })

  it('takes the queue and its pictures with a deleted session', () => {
    enqueuePrompt(sessionId, { id: 'a', text: 'look', images: [image] })

    deleteChatSession(sessionId, owner)

    const count = (table: string) =>
      (
        chatDatabase()
          .prepare(`select count(*) as rows from ${table} where session_id = ?`)
          .get(sessionId) as { rows: number }
      ).rows

    expect(count('queued_prompts')).toBe(0)
    expect(count('queued_prompt_images')).toBe(0)
  })
})
