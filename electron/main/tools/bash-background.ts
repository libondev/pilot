import type { ToolHost } from './types.js'
import type { AgentTool } from '@earendil-works/pi-agent-core'
import { isRecord } from '../../../shared/core/guards.js'
import { startBackground } from '../background/registry.js'
import { textResult } from './define.js'
import { connectionIdOfHost } from './workspace.js'

const backgroundHint =
  'Run the command in the background and return at once. Use background: true for long-lived commands such as a dev server; it keeps running until stopped with the background tool.'

/** pi's bash plus `background: true`, whose process Pilot holds until the user or the model stops it. */
export const withBackgroundMode = (tool: AgentTool<any>, host: ToolHost): AgentTool<any> => {
  const parameters = tool.parameters as {
    properties?: Record<string, unknown>
    [key: string]: unknown
  }
  const baseEnv = host.env
  const env = typeof baseEnv === 'function' ? baseEnv : () => baseEnv ?? {}

  return {
    ...tool,
    parameters: {
      ...parameters,
      properties: {
        ...parameters.properties,
        background: { type: 'boolean', description: backgroundHint },
      },
    } as typeof tool.parameters,
    description: `${tool.description} Set background: true for a long-lived command such as a dev server; it returns at once and keeps running until stopped with the background tool.`,
    execute: async (toolCallId, params, signal, onUpdate) => {
      const args = isRecord(params) ? { ...params } : {}
      const background = args.background === true

      delete args.background

      if (!background) {
        return tool.execute(toolCallId, args as typeof params, signal, onUpdate)
      }

      const command = typeof args.command === 'string' ? args.command.trim() : ''

      if (!command) {
        return textResult('A background command is required.', true)
      }

      if (!host.sessionId) {
        return textResult('Background processes need a conversation.', true)
      }

      const { process: info, output } = await startBackground({
        sessionId: host.sessionId,
        cwd: host.cwd,
        connectionId: connectionIdOfHost(host),
        command,
        env: env(),
      })

      if (info.status === 'running') {
        return textResult(
          [
            `Started background process ${info.id}${info.pid ? ` (pid ${info.pid})` : ''}.`,
            `Command: ${info.command}`,
            ...(info.url ? [`URL: ${info.url}`] : []),
            'Use the background tool (action "output" or "stop") when you need its log or want to stop it.',
          ].join('\n'),
        )
      }

      const tail = output.trim().split(/\r?\n/).slice(-25).join('\n')
      const lines = [
        `Background process ${info.id} ${info.status === 'stopped' ? 'was stopped' : 'exited'}.`,
        `Command: ${info.command}`,
        ...(info.exitCode !== undefined ? [`Exit code: ${info.exitCode}`] : []),
        ...(tail ? ['', 'Output:', tail] : []),
      ]

      return textResult(lines.join('\n'), info.status === 'failed' || (info.exitCode ?? 0) !== 0)
    },
  }
}
