import type { ChatUsage } from '../../../shared/chat/chat.js'
import * as z from 'zod'
import { defineTool } from './define.js'

/**
 * The one tool that hands work to a context of its own. It exists to keep the conversation small: a
 * search that would flood this transcript with raw output is answered here with a paragraph instead.
 *
 * It is read-only on purpose. Writing is the parent's job, behind the approval gate, and a sub-agent
 * cannot be shown an approval card — the user is not watching this context. The name says explore so
 * the model reaches for it to find things, not to change them.
 */

/** A short human figure for the tool card: what the sub-run spent, at a glance. */
const usageText = (usage: ChatUsage) =>
  usage.totalTokens >= 1000
    ? `${(usage.totalTokens / 1000).toFixed(1)}k tokens`
    : `${usage.totalTokens} tokens`

export const exploreName = 'explore'

export const exploreModule = defineTool({
  name: exploreName,
  label: 'Explore (sub-agent)',
  core: true,
  description: [
    'Search the codebase in a separate context and receive only the conclusion.',
    'Reach for it on any code search — finding the usages of a symbol or a dependency, reading through the files that use one, tracing how a subsystem is wired — and for any question whose raw output would flood this conversation.',
    'The prompt must be self-contained: this sub-agent sees nothing of this conversation. It reads and searches only; it cannot edit files, run commands or ask questions.',
    'Its answer lands here as a finding, so ask for exactly what this conversation needs next.',
  ].join(' '),
  group: 'chat',
  guideline:
    'Delegating searches keeps this conversation small. Route research through explore — finding where a symbol, dependency or setting is used; reading through several files to compare or summarize; tracing how a subsystem works end to end. Grep and read directly only for an exact string the user quoted, or a file you are about to edit.',
  schema: z.object({
    prompt: z
      .string()
      .describe(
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
        usage: result.usage ? usageText(result.usage) : undefined,
      },
    }
  },
})
