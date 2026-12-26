import { boolean, object, string } from 'zod'
import { subagentProfiles } from '../../../shared/tools/subagent-profiles.js'
import { defineTool, textResult } from './define.js'

/**
 * The one tool that hands work to a context of its own, to keep the conversation small: a search that
 * would flood this transcript with raw output is answered here with a paragraph instead.
 */

const exploreName = 'explore'

export const exploreModule = defineTool({
  name: exploreName,
  label: 'Explore (sub-agent)',
  defaultMode: subagentProfiles.explore.defaultMode,
  description: [
    'Search the codebase in a separate context and receive only the conclusion.',
    'It pays off when an answer takes several searches or several files to read, or when the raw output would flood this conversation; one file or one known string is cheaper to read here.',
    'The prompt must be self-contained: this sub-agent sees nothing of this conversation. It reads and searches only; it cannot edit files, run commands or ask questions.',
    'Each run is stored as a child subagent session you can inspect or steer; set `background: true` to return immediately with its id.',
  ].join(' '),
  group: 'chat',
  schema: object({
    prompt: string().describe(
      'A self-contained task: what to find, where to look, and what the answer should contain.',
    ),
    title: string().optional().describe('Optional short label for the child subagent session.'),
    background: boolean()
      .optional()
      .describe('Start in the background and return immediately with the subagent id.'),
  }),
  execute: async (params, host, { signal, toolCallId }) => {
    if (host.subagents) {
      const result = await host.subagents.spawn({
        kind: 'explore',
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
        },
        ...(result.status === 'error' ? { isError: true } : {}),
      }
    }

    if (!host.explore) {
      return textResult(
        'The explore tool is not available in this conversation: there is no model configured to run its sub-agent on.',
      )
    }

    const result = await host.explore(params.prompt, signal)

    return {
      content: [{ type: 'text', text: result.text }],
      details: {
        steps: result.steps,
      },
    }
  },
})
