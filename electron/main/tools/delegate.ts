import * as z from 'zod'
import { delegateName, subagentName } from '../../../shared/tools/delegate.js'
import { defineTool, textResult } from './define.js'

export const delegateModule = defineTool({
  name: delegateName,
  label: 'Delegate',
  group: 'chat',
  defaultMode: 'always',
  loadsWith: [subagentName],
  description:
    'Delegate a self-contained task to an agent in your current roster. Each run executes in a persisted child session with that agent’s own model, thinking level, tools, skills, and instructions. Set `background: true` to return immediately with its id.',
  schema: z.object({
    agent: z.string().describe('Target agent id from your available delegation roster.'),
    prompt: z
      .string()
      .describe(
        'Self-contained task description: what to accomplish, relevant context or note names, and expected output.',
      ),
    title: z.string().optional().describe('Optional short label for the child session.'),
    background: z
      .boolean()
      .optional()
      .describe('Start in the background and return immediately with the subagent id.'),
  }),
  execute: async (params, host, { signal, toolCallId }) => {
    if (!host.subagents) {
      return textResult('Delegation is not available in this conversation.', true)
    }

    const result = await host.subagents.spawn({
      agentId: params.agent.trim(),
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
              : `Subagent ID: ${result.id} (${result.agentName})\n\n${result.text}`,
        },
      ],
      details: {
        subagentId: result.id,
        agentId: result.agentId,
        agentName: result.agentName,
        status: result.status,
        steps: result.steps,
        files: result.files,
      },
      ...(result.status === 'error' ? { isError: true } : {}),
    }
  },
})
