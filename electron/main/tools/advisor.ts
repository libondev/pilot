import { object, string } from 'zod'
import { defineTool, textResult } from './define.js'

/**
 * The escalation tool: a stronger model answers one self-contained question with advice only. It is off
 * by default because every call is another paid request, and the timing is the model's to judge —
 * nothing here can force or limit how often it asks.
 */

const advisorName = 'advisor'

export const advisorModule = defineTool({
  name: advisorName,
  label: 'Advisor',
  group: 'chat',
  defaultMode: 'off',
  description: [
    'Use `advisor` proactively when a decision is expensive to get wrong: before committing to a plan on a multi-step task, after two failed attempts at the same problem, when you are guessing about requirements or design, or before saying a multi-step task is finished.',
    'It answers with advice only — it cannot run tools, edit files, reach the user or read this conversation. Ask one concrete, self-contained question and include every fact the answer relies on.',
    'Use it at most a couple of times per task, and skip it for small or routine steps.',
  ].join(' '),
  schema: object({
    question: string().describe(
      'The self-contained question to answer. The advisor sees only this text — not the conversation, tools or files — so include the facts and constraints it needs.',
    ),
  }),
  execute: async (params, host, { signal }) => {
    if (!host.advise) {
      return textResult(
        'The advisor is not available in this conversation: no model is configured to consult.',
      )
    }

    const result = await host.advise(params.question, signal)

    return textResult(result.text)
  },
})
