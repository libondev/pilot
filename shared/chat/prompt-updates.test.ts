import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, expect, it } from 'vite-plus/test'
import { setDataDirForTest } from '../storage/json-file.js'

const home = mkdtempSync(join(tmpdir(), 'pilot-prompt-state-'))
setDataDirForTest(home)

const { chatDatabase, closeChatDatabase } = await import('./chat-db.js')
const { defaultChatContainerId } = await import('./chat.js')
const { deleteChatSession, startSession } = await import('./chat-store.js')
const { dropPromptUpdatePast, readPromptState, readPromptUpdate, savePromptState } =
  await import('./prompt-updates.js')

afterAll(() => {
  closeChatDatabase()
  setDataDirForTest(undefined)
  rmSync(home, { recursive: true, force: true })
})

const startReply = () => {
  const id = randomUUID()

  startSession({
    id,
    containerId: defaultChatContainerId,
    model: { providerId: 'openai', modelId: 'gpt-5' },
    effort: 'off',
    prompt: 'go',
    runId: randomUUID(),
    owner: randomUUID(),
    replyId: randomUUID(),
  })

  return id
}

it('round trips the baseline and the current update', () => {
  const id = startReply()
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

  expect(readPromptState(id)).toBeUndefined()
  expect(readPromptUpdate(id)).toBeNull()

  savePromptState(id, inputs, '<context-update>changed</context-update>', 7)

  expect(readPromptState(id)).toEqual({
    inputs,
    updates: '<context-update>changed</context-update>',
    updateSeq: 7,
  })
  expect(readPromptUpdate(id)).toEqual({ text: '<context-update>changed</context-update>', seq: 7 })

  savePromptState(id, inputs, null, null)

  expect(readPromptState(id)).toEqual({ inputs, updates: null, updateSeq: null })
  expect(readPromptUpdate(id)).toBeNull()
})

it('drops the update a cut removed and keeps one inside what is left', () => {
  const id = startReply()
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

  savePromptState(id, inputs, '<context-update>changed</context-update>', 5)

  dropPromptUpdatePast(chatDatabase(), id, 5)
  expect(readPromptUpdate(id)).toEqual({ text: '<context-update>changed</context-update>', seq: 5 })

  dropPromptUpdatePast(chatDatabase(), id, 4)
  expect(readPromptState(id)).toEqual({ inputs, updates: null, updateSeq: null })
})

it('drops the state with its session', () => {
  const id = startReply()

  savePromptState(
    id,
    {
      custom: '',
      agent: '',
      instructions: '',
      skills: '',
      toolGuidelines: '',
      deferredTools: '',
      unavailableTools: '',
      delegation: '',
      subagentContext: '',
    },
    'update',
    null,
  )
  deleteChatSession(id, 'test-owner')

  expect(readPromptState(id)).toBeUndefined()
})
