import * as z from 'zod'
import { messageOf } from '../../../shared/core/guards.js'
import { sharedNoteName } from '../../../shared/tools/delegate.js'
import { defineTool, textResult } from './define.js'

export const sharedNoteModule = defineTool({
  name: sharedNoteName,
  label: 'Shared Notes',
  group: 'chat',
  defaultMode: 'always',
  description:
    'Read and write shared scratchpad notes scoped to the current conversation. Use named slots (e.g. `plan.md`, `api-contract.md`) to share structured context without overwriting another member’s draft. `write` replaces the entire note and accepts optional `expected_updated_at` for optimistic concurrency.',
  schema: z.object({
    action: z
      .enum(['list', 'read', 'write', 'append', 'delete'])
      .describe('Operation to perform on shared notes.'),
    name: z.string().optional().describe('Note slot name (required for every action except list).'),
    content: z.string().optional().describe('Content for write or append.'),
    expected_updated_at: z
      .string()
      .optional()
      .describe(
        'Optional updatedAt timestamp from a prior read/write; rejects write if another member updated the note meanwhile.',
      ),
  }),
  execute: async (params, host) => {
    if (!host.shared) {
      return textResult('Shared notes are unavailable in this conversation.', true)
    }

    try {
      if (params.action === 'list') {
        const notes = host.shared.notes.list()

        if (!notes.length) {
          return textResult('No shared notes yet.')
        }

        return textResult(
          notes
            .map((note) => {
              const author = note.authorName ? ` by ${note.authorName}` : ''
              return `${note.name} (${note.content.length} chars, updated ${note.updatedAt}${author})`
            })
            .join('\n'),
        )
      }

      const name = params.name?.trim()

      if (!name) {
        return textResult(`The "${params.action}" action requires a note name.`, true)
      }

      switch (params.action) {
        case 'read': {
          const note = host.shared.notes.read(name)

          if (!note) {
            return textResult(`Note "${name}" does not exist.`, true)
          }

          const author = note.authorName ? ` by ${note.authorName}` : ''

          return textResult(
            `# ${note.name}\n(updated ${note.updatedAt}${author})\n\n${note.content}`,
          )
        }
        case 'write': {
          if (params.content === undefined) {
            return textResult('The "write" action requires content.', true)
          }

          const note = host.shared.notes.write(name, params.content, params.expected_updated_at)

          return textResult(
            `Saved note "${note.name}" (${note.content.length} chars, updated ${note.updatedAt}).`,
          )
        }
        case 'append': {
          if (!params.content) {
            return textResult('The "append" action requires non-empty content.', true)
          }

          const note = host.shared.notes.append(name, params.content)

          return textResult(
            `Appended to note "${note.name}" (${note.content.length} chars, updated ${note.updatedAt}).`,
          )
        }
        case 'delete': {
          const deleted = host.shared.notes.delete(name)

          return textResult(
            deleted ? `Deleted note "${name}".` : `Note "${name}" did not exist.`,
            !deleted,
          )
        }
      }
    } catch (error) {
      return textResult(messageOf(error), true)
    }
  },
})
