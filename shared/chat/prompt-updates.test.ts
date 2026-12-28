import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, expect, it } from 'vite-plus/test'
import { setDataDirForTest } from '../storage/json-file.js'

const home = mkdtempSync(join(tmpdir(), 'pilot-prompt-state-'))
setDataDirForTest(home)

const { closeChatDatabase } = await import('./chat-db.js')
const { defaultChatContainerId } = await import('./chat.js')
const { deleteChatSession, startSession } = await import('./chat-store.js')
const { readPromptState, readPromptUpdates, savePromptState } = await import('./prompt-updates.js')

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
  expect(readPromptUpdates(id)).toBeNull()

  savePromptState(id, inputs, '<context-update>changed</context-update>')

  expect(readPromptState(id)).toEqual({
    inputs,
    updates: '<context-update>changed</context-update>',
  })

  savePromptState(id, inputs, null)

  expect(readPromptState(id)).toEqual({ inputs, updates: null })
  expect(readPromptUpdates(id)).toBeNull()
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
  )
  deleteChatSession(id, 'test-owner')

  expect(readPromptState(id)).toBeUndefined()
})
