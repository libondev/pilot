import type { ChatTodo } from '../../../shared/chat/chat.js'
import type { ToolHost } from './types.js'
import { describe, expect, it } from 'vite-plus/test'
import { todoListModule } from './todo-list.js'

const stubHost = (setTodos: (todos: ChatTodo[]) => void | Promise<void>): ToolHost => ({
  cwd: '/repo',
  roots: [{ label: 'repo', path: '/repo', connectionId: 'local' }],
  resolvePath: (value) => ({
    path: value,
    location: { connectionId: 'local', path: value },
    note: null,
  }),
  notify: () => {},
  ask: async () => ({}),
  setTodos,
})

describe('todo_list tool', () => {
  it('stores the step text in label, the field PTodoList renders', async () => {
    let seen: ChatTodo[] = []
    const tool = todoListModule.create(
      stubHost((todos) => {
        seen = todos
      }),
    )

    const result = await tool.execute(
      'call-1',
      { todos: [{ label: 'Read the schema', status: 'in_progress' }] },
      new AbortController().signal,
    )

    expect(seen).toEqual([{ label: 'Read the schema', description: '', status: 'in_progress' }])
    expect(result.content).toEqual([
      { type: 'text', text: 'Plan updated: 1 step (1 in progress).' },
    ])
  })

  it('treats an empty list as removing the plan', async () => {
    let seen: ChatTodo[] | undefined
    const tool = todoListModule.create(
      stubHost((todos) => {
        seen = todos
      }),
    )

    const result = await tool.execute('call-1', { todos: [] }, new AbortController().signal)

    expect(seen).toEqual([])
    expect(result.content).toEqual([{ type: 'text', text: 'Plan cleared.' }])
  })
})
