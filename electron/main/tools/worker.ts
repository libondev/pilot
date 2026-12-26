import { boolean, object, string } from 'zod'
import { subagentProfiles } from '../../../shared/tools/subagent-profiles.js'
import { defineTool, textResult } from './define.js'

/**
 * A writable sub-agent in a persisted child session of its own. Off by default: turning it on is
 * the user's decision.
 */

const workerToolName = 'worker'

export const workerModule = defineTool({
  name: workerToolName,
  label: 'Worker (sub-agent)',
  group: 'chat',
  defaultMode: subagentProfiles.worker.defaultMode,
  description: [
    'Use `worker` for a self-contained edit that would take several tool calls and flood this conversation with raw output.',
    'It reads, searches, edits and writes files, and returns a summary and the files it changed.',
    'The prompt must be self-contained: the worker sees nothing of this conversation. It cannot run shell commands or see your earlier turns.',
    'Each run is stored as a child subagent session you can inspect or steer; set `background: true` to return immediately with its id.',
  ].join(' '),
  schema: object({
    prompt: string().describe(
      'The task: what to change, where, and what the result should satisfy. Self-contained, with no reference to this conversation.',
    ),
    title: string().optional().describe('Optional short label for the child subagent session.'),
    background: boolean()
      .optional()
      .describe('Start in the background and return immediately with the subagent id.'),
  }),
  execute: async (params, host, { signal, toolCallId }) => {
    if (host.subagents) {
      const result = await host.subagents.spawn({
        kind: 'worker',
        prompt: params.prompt,
        title: params.title,
        background: params.background,
        parentToolCallId: toolCallId,
        signal,
      })

      return {
        content: [
          {
            type: 'text',
            text:
              params.background === true
                ? result.text
                : `Subagent ID: ${result.id}\n\n${result.text}`,
          },
        ],
        details: {
          subagentId: result.id,
          status: result.status,
          steps: result.steps,
          files: result.files,
        },
        ...(result.status === 'error' ? { isError: true } : {}),
      }
    }

    if (!host.work) {
      return textResult(
        'The worker is not available in this conversation: no model is configured to run it on.',
      )
    }

    const result = await host.work(params.prompt, signal, toolCallId)

    return {
      content: [{ type: 'text', text: result.text }],
      details: { steps: result.steps, files: result.files },
    }
  },
})
