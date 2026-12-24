import { boolean, enum as zEnum, number, object, string } from 'zod'
import {
  readSessionDefaultLimit,
  readSessionForTool,
  readSessionMaxLimit,
} from '../session-context.js'
import { defineTool, textResult } from './define.js'

export const readSessionName = 'read_session'

export const readSessionModule = defineTool({
  name: readSessionName,
  replay: 'safe',
  concurrencySafe: true,
  label: 'Read session',
  group: 'chat',
  defaultMode: 'lazy',
  guideline:
    'When a user prompt contains a `<referenced-session mode="index">` block and you need more detail from that conversation, call `read_session` with its `sessionId`.',
  description: [
    'Inspect another Pilot conversation stored locally.',
    'Use mode "summary" for its compaction summary and prompt outline with seq numbers, "messages" to page through messages starting at fromSeq, or "search" with a query to find matching messages.',
    'Cannot read the current conversation.',
  ].join(' '),
  schema: object({
    sessionId: string().describe('UUID of the conversation to read.'),
    mode: zEnum(['summary', 'messages', 'search'])
      .optional()
      .describe('What to read: "messages" (default), "summary", or "search".'),
    fromSeq: number()
      .int()
      .min(1)
      .optional()
      .describe('First message seq to return in "messages" mode (default 1).'),
    limit: number()
      .int()
      .min(1)
      .max(readSessionMaxLimit)
      .optional()
      .describe(
        `Maximum messages to return in "messages" mode (default ${readSessionDefaultLimit}, max ${readSessionMaxLimit}).`,
      ),
    includeToolOutputs: boolean()
      .optional()
      .describe('Include truncated tool outputs in "messages" mode (default false).'),
    query: string().optional().describe('Keyword to search for in "search" mode.'),
  }),
  execute: async (params, host) => {
    const result = readSessionForTool({
      currentSessionId: host.sessionId,
      sessionId: params.sessionId,
      mode: params.mode ?? 'messages',
      fromSeq: params.fromSeq,
      limit: params.limit,
      includeToolOutputs: params.includeToolOutputs,
      query: params.query,
    })

    return textResult(result.text, result.isError)
  },
})
