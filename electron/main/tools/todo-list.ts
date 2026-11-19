import type { ChatTodo, ChatTodoStatus } from '../../../shared/chat/chat.js'
import * as z from 'zod'
import { defineTool } from './define.js'

/**
 * The plan tool. Its items mirror pxd's `TodoOption` for the same reason ask_user mirrors the
 * questionnaire: the renderer binds the stored list to the component untouched.
 *
 * Write semantics, not patch semantics: the model sends the whole list on every call, so a step
 * that keeps its position also keeps its identity and only its status changes. A patch format
 * would need ids the model has to remember across turns, which it does not reliably do.
 */

const statusSchema = z.enum(['pending', 'in_progress', 'completed', 'canceled'])

const todoListSchema = z.object({
  todos: z
    .array(
      z.object({
        content: z.string().min(1).describe('The step itself, short and in the imperative.'),
        status: statusSchema.describe(
          'pending: not started; in_progress: being worked on now; completed: finished; canceled: dropped from the plan.',
        ),
        description: z
          .string()
          .optional()
          .describe('Optional second line for the detail a one-line step cannot hold.'),
      }),
    )
    .describe(
      'The complete plan, replacing the previous list; an empty list removes a plan that no longer applies.',
    ),
})

/** What the model reads back: a confirmation that also restates where the plan stands. */
const summaryText = (todos: readonly ChatTodo[]) => {
  if (!todos.length) {
    return 'Plan cleared.'
  }

  const count = (status: ChatTodoStatus) => todos.filter((todo) => todo.status === status).length
  const parts = [
    { count: count('completed'), label: 'completed' },
    { count: count('in_progress'), label: 'in progress' },
    { count: count('pending'), label: 'pending' },
    { count: count('canceled'), label: 'canceled' },
  ]
    .filter((entry) => entry.count > 0)
    .map((entry) => `${entry.count} ${entry.label}`)

  return `Plan updated: ${todos.length} step${todos.length === 1 ? '' : 's'} (${parts.join(', ')}).`
}

export const todoListModule = defineTool({
  name: 'todo_list',
  label: 'Update the plan',
  // On demand: the guideline still names it, so a plan costs one search and only when it is wanted
  core: false,
  description: [
    'Keep the plan for the current task as a checklist the user watches while you work.',
    'Send the whole list on every call: a step keeps its place by position and only its status changes.',
    'Use it for work that takes several steps, marking a step in_progress when you start it and completed as soon as it is done',
    'rather than reporting the whole plan at the end. Skip it for a single short action.',
    'An empty list removes the plan.',
  ].join(' '),
  group: 'chat',
  guideline:
    'For work with several steps, keep the plan current with todo_list and update each step as you start and finish it.',
  schema: todoListSchema,
  execute: async (params, host) => {
    const todos: ChatTodo[] = params.todos.map((todo) => ({
      content: todo.content,
      description: todo.description ?? '',
      status: todo.status,
    }))

    await host.setTodos(todos)

    // `details` is required by pi's result type; the list itself reaches the user through the state
    return { content: [{ type: 'text', text: summaryText(todos) }], details: { todos } }
  },
})
