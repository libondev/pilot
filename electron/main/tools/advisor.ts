import { object, string } from 'zod'
import { defineTool } from './define.js'

/**
 * The escalation tool: a stronger model reads this conversation and answers one question. It is off
 * by default because every call pays for the whole transcript again, and the timing is the model's
 * to judge — nothing here can force or limit how often it asks.
 */

export const advisorName = 'advisor'

export const advisorModule = defineTool({
  name: advisorName,
  label: 'Advisor',
  group: 'chat',
  defaultMode: 'off',
  description: [
    'Ask a second, usually stronger model for guidance, with this entire conversation in front of it.',
    'Worth a call where a wrong decision is expensive: before committing to an approach on a long task, when the same error keeps coming back, or before claiming the work is done.',
    'It reads the recent turns of this conversation, tool calls and results included, and answers with advice only — it cannot run tools, edit files or reach the user.',
    'Skip it for small or routine steps: each call sends the whole transcript again.',
  ].join(' '),
  guideline:
    'Call `advisor` when a decision is expensive to get wrong — before committing to a plan on a multi-step task, when an error keeps repeating, or before you say the work is finished. Ask it one concrete question.',
  schema: object({
    question: string().describe(
      'What you want reviewed or decided, and why it is not obvious. The advisor already sees this conversation, so do not repeat it.',
    ),
  }),
  execute: async (params, host, { signal }) => {
    if (!host.advise) {
      return {
        content: [
          {
            type: 'text',
            text: 'The advisor is not available in this conversation: no model is configured to consult.',
          },
        ],
        details: {},
      }
    }

    const result = await host.advise(params.question, signal)
    const note = result.trimmed ? 'The advisor read only the newest part of this conversation.' : ''

    return {
      content: [
        {
          type: 'text',
          text: note ? `${note}\n\n${result.text}` : result.text,
        },
      ],
      details: { trimmed: result.trimmed },
    }
  },
})
