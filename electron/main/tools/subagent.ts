import * as z from 'zod'
import { messageOf } from '../../../shared/core/guards.js'
import { multiInstanceHandles } from '../../../shared/squads/mentions.js'
import { subagentName } from '../../../shared/tools/delegate.js'
import { defineTool, textResult } from './define.js'

const subagentSchema = z.object({
  action: z
    .enum(['list', 'read', 'wait', 'steer', 'follow_up', 'stop'])
    .describe(
      'list: child subagents; read: transcript summary; wait: block until finished; steer: inject guidance into active run; follow_up: queue next prompt; stop: abort active run.',
    ),
  id: z
    .string()
    .optional()
    .describe('Child subagent session id; required for every action except list.'),
  prompt: z.string().optional().describe('Prompt text for steer or follow_up.'),
  from_seq: z.number().int().min(1).optional().describe('Starting message seq for read.'),
  timeout_ms: z
    .number()
    .int()
    .min(1000)
    .max(600_000)
    .optional()
    .describe('Maximum wait time in milliseconds for wait (default 300000).'),
})

export const subagentModule = defineTool({
  name: subagentName,
  label: 'Subagent',
  group: 'chat',
  defaultMode: 'always',
  description:
    'Inspect, wait on, steer, queue a follow-up for, or stop persisted child subagent sessions spawned by delegate. To continue an idle child session on the same task, prefer `delegate` with `subagent_id`.',
  schema: subagentSchema,
  execute: async (params, host, { signal }) => {
    if (!host.subagents) {
      return textResult('Subagent management is not available in this conversation.', true)
    }

    if (params.action === 'list') {
      const items = host.subagents.list()

      if (!items.length) {
        return textResult('No subagents in this conversation.')
      }

      const multiHandles = multiInstanceHandles(items)

      return textResult(
        items
          .map((item) => {
            const state = item.running
              ? item.waiting
                ? `waiting (${item.waiting})`
                : 'running'
              : (item.runStatus ?? 'idle')

            const role = item.role ? ` — ${item.role}` : ''
            const handle = multiHandles.get(item.id)
            const label = handle ? `${item.agentName} · @${handle}` : item.agentName

            return `${item.id} [${label}] ${state} (${item.messageCount} msgs) — ${item.title}${role}`
          })
          .join('\n'),
      )
    }

    const id = params.id?.trim()

    if (!id) {
      return textResult(`The "${params.action}" action needs a subagent id.`, true)
    }

    try {
      switch (params.action) {
        case 'read': {
          const result = host.subagents.read(id, params.from_seq)
          const body = result.messages.length
            ? result.messages
                .map((msg) => `#${msg.seq} [${msg.role}] ${msg.text || msg.error || '(empty)'}`)
                .join('\n\n')
            : '(no messages)'

          return textResult(
            `${result.id} [${result.agentName}] ${result.status} — ${result.title}\n\n${body}`,
          )
        }
        case 'wait': {
          const result = await host.subagents.wait(id, {
            signal,
            timeoutMs: params.timeout_ms,
          })

          return textResult(
            `Subagent ${result.id} (${result.status}):\n\n${result.text}`,
            result.status === 'error',
          )
        }
        case 'steer': {
          const text = params.prompt?.trim()

          if (!text) {
            return textResult('The "steer" action needs a prompt.', true)
          }

          const steered = await host.subagents.steer(id, text)

          return textResult(
            steered
              ? `Steered running subagent ${id}.`
              : `Subagent ${id} was idle; started a new turn with the prompt.`,
          )
        }
        case 'follow_up': {
          const text = params.prompt?.trim()

          if (!text) {
            return textResult('The "follow_up" action needs a prompt.', true)
          }

          await host.subagents.followUp(id, text)

          return textResult(`Queued follow-up for subagent ${id}.`)
        }
        case 'stop': {
          const stopped = host.subagents.stop(id)

          return textResult(stopped ? `Stopped subagent ${id}.` : `Subagent ${id} was not running.`)
        }
      }
    } catch (error) {
      return textResult(messageOf(error), true)
    }
  },
})
