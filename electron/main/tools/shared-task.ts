import type { SharedTask, SharedTaskFileConflict } from '../../../shared/chat/chat.js'
import * as z from 'zod'
import { sharedTaskStatuses } from '../../../shared/chat/chat.js'
import { messageOf } from '../../../shared/core/guards.js'
import { sharedTaskName } from '../../../shared/tools/delegate.js'
import { defineTool, textResult } from './define.js'

const formatConflicts = (conflicts: readonly SharedTaskFileConflict[]): string[] =>
  conflicts.map(
    (conflict) =>
      `WARNING: File scope overlaps with #${conflict.taskId} "${conflict.title}"${conflict.owner ? ` (@${conflict.owner})` : ''}: ${conflict.files.join(', ')}.`,
  )

const formatTaskLine = (task: SharedTask, byId: ReadonlyMap<number, SharedTask>): string => {
  const parts = [`#${task.id} [${task.status}] ${task.title}`]

  if (task.owner) {
    parts.push(`@${task.owner}`)
  }

  if (task.dependsOn?.length) {
    const depText = task.dependsOn
      .map((depId) => {
        const dep = byId.get(depId)

        return dep ? `#${depId} [${dep.status}]` : `#${depId}`
      })
      .join(', ')
    parts.push(`deps: ${depText}`)
  }

  if (task.files?.length) {
    parts.push(`files: ${task.files.join(', ')}`)
  }

  if (task.note) {
    parts.push(`note: ${task.note}`)
  }

  return parts.join(' | ')
}

export const sharedTaskModule = defineTool({
  name: sharedTaskName,
  label: 'Shared Tasks',
  group: 'chat',
  defaultMode: 'always',
  description:
    'Manage structured tasks on the current conversation’s shared task board. Track task status, owner (e.g. `worker#1`), dependencies (`depends_on`), and scoped `files`. Detects overlapping file scopes across active tasks and dependency cycles.',
  schema: z.object({
    action: z
      .enum(['list', 'create', 'update', 'delete'])
      .describe('Operation to perform on the shared task board.'),
    id: z.number().int().min(1).optional().describe('Task id for update or delete.'),
    title: z.string().optional().describe('Short task title (required for create).'),
    description: z.string().optional().describe('Optional task details or acceptance criteria.'),
    status: z
      .enum(sharedTaskStatuses)
      .optional()
      .describe('Task status: pending, in_progress, blocked, or done.'),
    owner: z
      .string()
      .nullable()
      .optional()
      .describe(
        'Assignee handle or agent id (e.g. `worker`, `worker#1`, `leader`); null clears it.',
      ),
    depends_on: z
      .array(z.number().int().min(1))
      .optional()
      .describe('Task ids that must finish before this task starts.'),
    files: z.array(z.string()).optional().describe('Scoped file or folder paths this task owns.'),
    note: z.string().optional().describe('Short status note, blocker, or handoff summary.'),
  }),
  execute: async (params, host) => {
    if (!host.shared) {
      return textResult('Shared tasks are unavailable in this conversation.', true)
    }

    try {
      if (params.action === 'list') {
        const tasks = host.shared.tasks.list()

        if (!tasks.length) {
          return textResult('No shared tasks yet.')
        }

        const byId = new Map(tasks.map((task) => [task.id, task]))
        const counts = {
          pending: 0,
          in_progress: 0,
          blocked: 0,
          done: 0,
        }

        for (const task of tasks) {
          counts[task.status] += 1
        }

        const lines = [
          `${tasks.length} task(s): ${counts.done} done, ${counts.in_progress} in progress, ${counts.blocked} blocked, ${counts.pending} pending.`,
          ...tasks.map((task) => formatTaskLine(task, byId)),
        ]

        return textResult(lines.join('\n'))
      }

      if (params.action === 'create') {
        const title = params.title?.trim()

        if (!title) {
          return textResult('The "create" action requires a title.', true)
        }

        const result = host.shared.tasks.create({
          title,
          description: params.description,
          status: params.status,
          owner: params.owner ?? undefined,
          dependsOn: params.depends_on,
          files: params.files,
          note: params.note,
        })
        const all = host.shared.tasks.list()
        const byId = new Map(all.map((task) => [task.id, task]))
        const lines = [`Created ${formatTaskLine(result.task, byId)}`]

        if (result.task.status === 'in_progress' && result.unfinishedDeps.length) {
          lines.push(
            `WARNING: Task #${result.task.id} started before dependency ${result.unfinishedDeps.map((depId) => `#${depId}`).join(', ')} finished.`,
          )
        }

        lines.push(...formatConflicts(result.conflicts))

        return textResult(lines.join('\n'))
      }

      if (params.id === undefined) {
        return textResult(`The "${params.action}" action requires a task id.`, true)
      }

      if (params.action === 'delete') {
        const deleted = host.shared.tasks.delete(params.id)

        return textResult(
          deleted ? `Deleted task #${params.id}.` : `Task #${params.id} did not exist.`,
          !deleted,
        )
      }

      const result = host.shared.tasks.update(params.id, {
        ...(params.title !== undefined ? { title: params.title } : {}),
        ...(params.description !== undefined ? { description: params.description } : {}),
        ...(params.status !== undefined ? { status: params.status } : {}),
        ...(params.owner !== undefined ? { owner: params.owner } : {}),
        ...(params.depends_on !== undefined ? { dependsOn: params.depends_on } : {}),
        ...(params.files !== undefined ? { files: params.files } : {}),
        ...(params.note !== undefined ? { note: params.note } : {}),
      })
      const all = host.shared.tasks.list()
      const byId = new Map(all.map((task) => [task.id, task]))
      const lines = [`Updated ${formatTaskLine(result.task, byId)}`]

      if (result.task.status === 'in_progress' && result.unfinishedDeps.length) {
        lines.push(
          `WARNING: Task #${result.task.id} is in progress before dependency ${result.unfinishedDeps.map((depId) => `#${depId}`).join(', ')} finished.`,
        )
      }

      lines.push(...formatConflicts(result.conflicts))

      if (result.newlyUnblocked.length) {
        lines.push(
          `Unblocked: ${result.newlyUnblocked.map((task) => `#${task.id} "${task.title}"${task.owner ? ` (@${task.owner})` : ''}`).join(', ')}.`,
        )
      }

      return textResult(lines.join('\n'))
    } catch (error) {
      return textResult(messageOf(error), true)
    }
  },
})
