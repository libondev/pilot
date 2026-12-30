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
    'Delegate a task to an agent in your current roster. Omit `subagent_id` to start a fresh persisted child session for a new or parallel task; pass `subagent_id` to continue an existing idle child session with its prior context and prompt cache intact (use for rework, review fixes, or follow-ups on the same task). Set `background: true` to return immediately with its id.',
  schema: z.object({
    agent: z.string().describe('Target agent id from your available delegation roster.'),
    prompt: z
      .string()
      .describe(
        'Task instructions. For a new session, make it self-contained (goal, relevant context or note names, expected output); when continuing `subagent_id`, state only the new feedback, fix, or next step.',
      ),
    subagent_id: z
      .string()
      .optional()
      .describe(
        'Optional existing subagent id to continue in the same child session. Use for rework, review fixes, or follow-ups on the same task; omit to start a fresh session for a new or parallel task.',
      ),
    title: z
      .string()
      .optional()
      .describe(
        'Optional short label for a new child session (ignored when continuing `subagent_id`).',
      ),
    background: z
      .boolean()
      .optional()
      .describe('Start in the background and return immediately with the subagent id.'),
  }),
  execute: async (params, host, { signal, toolCallId }) => {
    if (!host.subagents) {
      return textResult('Delegation is not available in this conversation.', true)
    }

    const agentId = params.agent.trim()
    const subagentId = params.subagent_id?.trim()
    const result = subagentId
      ? await host.subagents.resume({
          subagentId,
          agentId,
          prompt: params.prompt,
          background: params.background,
          parentToolCallId: toolCallId,
          signal,
        })
      : await host.subagents.spawn({
          agentId,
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
