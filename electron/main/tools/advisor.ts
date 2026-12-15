import { object, string } from 'zod'
import { defineTool } from './define.js'

/**
 * The escalation tool: a stronger model reads the recent turns of this conversation and answers one
 * question. It is off by default because every call pays for the transcript again, and the timing is
 * the model's to judge — nothing here can force or limit how often it asks.
 */

const advisorName = 'advisor'

export const advisorModule = defineTool({
  name: advisorName,
  label: 'Advisor',
  group: 'chat',
  defaultMode: 'off',
  description: [
    'Use `advisor` proactively when a decision is expensive to get wrong: before committing to a plan on a multi-step task, after two failed attempts at the same problem, when you are guessing about requirements or design, or before saying a multi-step task is finished.',
    'It reads the recent turns of this conversation, tool calls and results included, and answers with advice only — it cannot run tools, edit files or reach the user. Ask one concrete, self-contained question; it may not see turns older than what it was given.',
    'Use it at most a couple of times per task, and skip it for small or routine steps.',
  ].join(' '),
  schema: object({
    question: string().describe(
      'What you want reviewed or decided, and why it is not obvious. The advisor already sees the recent turns of this conversation, so do not repeat them; include any older facts the question relies on.',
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
