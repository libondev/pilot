import type { ChatQuestion } from '../../../shared/chat/chat.js'
import type { ToolHost } from './types.js'
import { describe, expect, it } from 'vite-plus/test'
import { askUserModule } from './ask-user.js'

const stubHost = (ask: ToolHost['ask']): ToolHost => ({
  cwd: '/repo',
  roots: [{ label: 'repo', path: '/repo', connectionId: 'local' }],
  resolvePath: (value) => ({
    path: value,
    location: { connectionId: 'local', path: value },
    note: null,
  }),
  notify: () => {},
  ask,
  setTodos: async () => {},
})

describe('ask_user tool', () => {
  it('always enables freeform input even when concrete options are provided', async () => {
    let seen: ChatQuestion[] = []
    const tool = askUserModule.create(
      stubHost(async (questions) => {
        seen = questions

        return {
          Approach: { selected: [], freeText: 'Use option C instead', skipped: false },
        }
      }),
    )

    const result = await tool.execute(
      'call-1',
      {
        questions: [
          {
            header: 'Approach',
            question: 'Which approach should we take?',
            options: [
              { label: 'Option A', description: 'First choice' },
              { label: 'Option B', description: 'Second choice' },
            ],
          },
        ],
      },
      new AbortController().signal,
    )

    expect(seen).toHaveLength(1)
    expect(seen[0]?.allowFreeformInput).toBe(true)
    expect(result.content).toEqual([
      { type: 'text', text: '- Approach (Which approach should we take?): Use option C instead' },
    ])
  })
})
