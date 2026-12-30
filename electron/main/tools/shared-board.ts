import * as z from 'zod'
import { maxBoardBodyLength } from '../../../shared/chat/shared-store.js'
import { messageOf } from '../../../shared/core/guards.js'
import { sharedBoardName } from '../../../shared/tools/delegate.js'
import { defineTool, textResult } from './define.js'

const defaultReadLimit = 30
const maxPreviewBodyLength = 2_000

export const sharedBoardModule = defineTool({
  name: sharedBoardName,
  label: 'Shared Board',
  group: 'chat',
  defaultMode: 'always',
  description:
    'Read or post concise updates on the current conversation’s append-only shared board. Mention `@<agent-id>` (or `@<agent-id>#<n>` when multiple instances of a role exist) or `@leader` in the body to wake that teammate.',
  schema: z.object({
    action: z
      .enum(['read', 'post'])
      .describe('read: fetch board entries from from_seq; post: append a concise update.'),
    from_seq: z.number().int().min(1).optional().describe('Starting seq for read (default 1).'),
    limit: z
      .number()
      .int()
      .min(1)
      .max(100)
      .optional()
      .describe(`Max entries to return for read (default ${defaultReadLimit}, max 100).`),
    kind: z
      .enum(['update', 'result', 'error', 'note'])
      .optional()
      .describe('Entry kind for post (default "update").'),
    body: z
      .string()
      .optional()
      .describe(
        'Message body for post. Use `@<agent-id>`, `@<agent-id>#<n>` (for multi-instance roles), or `@leader` to wake a teammate.',
      ),
  }),
  execute: async (params, host) => {
    if (!host.shared) {
      return textResult('Shared board is unavailable in this conversation.', true)
    }

    try {
      if (params.action === 'read') {
        const limit = params.limit ?? defaultReadLimit
        const fetched = host.shared.board.list(params.from_seq, limit + 1)

        if (!fetched.length) {
          return textResult('No shared board entries.')
        }

        const handles = host.shared.board.handles?.()
        const hasMore = fetched.length > limit
        const entries = hasMore ? fetched.slice(0, limit) : fetched
        const lines = entries.map((entry) => {
          const preview =
            entries.length > 1 && entry.body.length > maxPreviewBodyLength
              ? `${entry.body.slice(0, maxPreviewBodyLength)}... [truncated; read full #${entry.seq} with from_seq=${entry.seq}, limit=1]`
              : entry.body
          const authorHandle = entry.authorSessionId
            ? handles?.get(entry.authorSessionId)
            : undefined
          const dispatchHandle =
            entry.kind === 'dispatch' && entry.threadId ? handles?.get(entry.threadId) : undefined
          const author = authorHandle
            ? `${entry.authorName || 'System'} (@${authorHandle})`
            : entry.authorName || 'System'
          const kindLabel = dispatchHandle ? `${entry.kind} → @${dispatchHandle}` : entry.kind

          return `#${entry.seq} [${kindLabel}] ${author} (${entry.createdAt}): ${preview}`
        })

        if (hasMore) {
          const nextSeq = entries[entries.length - 1].seq + 1
          lines.push(
            `(More entries available — call \`shared_board\` with action="read" and from_seq=${nextSeq}.)`,
          )
        }

        return textResult(lines.join('\n'))
      }

      const body = params.body?.trim()

      if (!body) {
        return textResult('The "post" action requires a body.', true)
      }

      const outcome = await host.shared.board.post(params.kind ?? 'update', body)
      const notes = [`Posted #${outcome.entry.seq} [${outcome.entry.kind}] to the shared board.`]

      if (outcome.truncated) {
        notes.push(
          `Body exceeded ${maxBoardBodyLength} chars and was truncated; split long updates or use \`shared_note\`.`,
        )
      }

      if (outcome.woken.length) {
        notes.push(`Woke: ${outcome.woken.map((id) => `@${id}`).join(', ')}.`)
      }

      if (outcome.skippedBudget.length) {
        notes.push(
          `Wakeup budget reached; skipped: ${outcome.skippedBudget.map((id) => `@${id}`).join(', ')}.`,
        )
      }

      if (outcome.failed.length) {
        notes.push(
          `Failed to wake: ${outcome.failed.map((item) => `@${item.target} (${item.reason})`).join(', ')}.`,
        )
      }

      if (outcome.peerDisabled) {
        notes.push(
          'Peer @mention wakeups are disabled for this conversation; the note stays passive.',
        )
      }

      if (outcome.ignoredMentions.length) {
        const list = outcome.ignoredMentions.map((id) => `@${id}`).join(', ')

        if (outcome.availableTargets.length) {
          const valid = outcome.availableTargets.map((id) => `@${id}`).join(', ')
          notes.push(`Ignored unknown mentions: ${list} (available: ${valid}).`)
        } else {
          notes.push(`Ignored mentions (${list}): the shared roster is empty.`)
        }
      }

      return textResult(notes.join(' '))
    } catch (error) {
      return textResult(messageOf(error), true)
    }
  },
})
