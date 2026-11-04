import { object, string } from 'zod'
import { defineTool } from './define.js'

/**
 * The one tool that hands work to a context of its own. It exists to keep the conversation small: a
 * search that would flood this transcript with raw output is answered here with a paragraph instead.
 *
 * It is read-only on purpose. Writing is the parent's job, behind the approval gate, and a sub-agent
 * cannot be shown an approval card — the user is not watching this context. The name says explore so
 * the model reaches for it to find things, not to change them.
 */

export const exploreName = 'explore'

export const exploreModule = defineTool({
  name: exploreName,
  label: 'Explore (sub-agent)',
  core: true,
  description: [
    'Search the codebase in a separate context and receive only the conclusion.',
    'It pays off when an answer takes several searches or several files to read, or when the raw output would flood this conversation; one file or one known string is cheaper to read here.',
    'The prompt must be self-contained: this sub-agent sees nothing of this conversation. It reads and searches only; it cannot edit files, run commands or ask questions.',
  ].join(' '),
  group: 'chat',
  guideline:
    'Explore saves this conversation the raw output of a search at the cost of one more round trip, so weigh it against reading the few files yourself. Its answer is a summary: read the exact lines before you edit them.',
  schema: object({
    prompt: string().describe(
      'A self-contained task: what to find, where to look, and what the answer should contain.',
    ),
  }),
  execute: async (params, host) => {
    if (!host.explore) {
      return {
        content: [
          {
            type: 'text',
            text: 'The explore tool is not available in this conversation: there is no model configured to run its sub-agent on.',
          },
        ],
        details: {},
      }
    }

    const result = await host.explore(params.prompt)

    return {
      content: [{ type: 'text', text: result.text }],
      details: {
        steps: result.steps,
      },
    }
  },
})
