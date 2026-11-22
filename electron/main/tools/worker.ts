import { object, string } from 'zod'
import { subagentProfiles } from '../../../shared/tools/subagent-profiles.js'
import { defineTool } from './define.js'

/**
 * A writable sub-agent in a context of its own. Unlike `explore`, its file changes go through the
 * parent's gate, so the same approvals, hooks and `/rewind` snapshots apply. Off by default: turning
 * it on is the user's decision.
 */

const workerToolName = 'worker'

export const workerModule = defineTool({
  name: workerToolName,
  label: 'Worker (sub-agent)',
  group: 'chat',
  defaultMode: subagentProfiles.worker.defaultMode,
  description: [
    'Hand a bounded, self-contained task to a sub-agent that can read, search, edit and write files, then receive a summary and the list of files it changed.',
    'Use it when a task takes several searches and edits but its raw output would flood this conversation.',
    'The prompt must be self-contained: the worker sees nothing of this conversation. It cannot run shell commands, ask the user or see your earlier turns.',
    'Use edit and write for changes; those writes always ask for approval, and they are part of this turn so they can be rolled back with it.',
  ].join(' '),
  guideline:
    'Use `worker` for a self-contained edit that would take several tool calls; its writes always ask for approval, and it returns a summary and the files it changed.',
  schema: object({
    prompt: string().describe(
      'The task: what to change, where, and what the result should satisfy. Self-contained, with no reference to this conversation.',
    ),
  }),
  execute: async (params, host, { signal, toolCallId }) => {
    if (!host.work) {
      return {
        content: [
          {
            type: 'text',
            text: 'The worker is not available in this conversation: no model is configured to run it on.',
          },
        ],
        details: {},
      }
    }

    const result = await host.work(params.prompt, signal, toolCallId)

    return {
      content: [{ type: 'text', text: result.text }],
      details: { steps: result.steps, files: result.files },
    }
  },
})
