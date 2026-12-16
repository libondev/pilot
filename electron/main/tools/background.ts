import * as z from 'zod'
import { messageOf } from '../../../shared/core/guards.js'
import { listBackground, outputBackground, stopBackground } from '../background/registry.js'
import { defineTool, textResult } from './define.js'

const backgroundSchema = z.object({
  action: z
    .enum(['list', 'output', 'stop'])
    .describe(
      'list: processes started in this conversation; output: log tail; stop: end a process tree.',
    ),
  id: z.string().optional().describe('Process id such as "bg-1"; needed for output and stop.'),
  lines: z
    .number()
    .int()
    .min(1)
    .max(500)
    .optional()
    .describe('For output: trailing log lines (default 80).'),
})

const statusOf = (process: { status: string; exitCode?: number }) =>
  process.status === 'exited' && process.exitCode !== undefined
    ? `exited (code ${process.exitCode})`
    : process.status

const elapsedOf = (startedAt: number, endedAt?: number) => {
  const seconds = Math.max(0, Math.round(((endedAt ?? Date.now()) - startedAt) / 1000))

  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m${seconds % 60}s`
}

export const backgroundModule = defineTool({
  name: 'background',
  label: 'Background process',
  defaultMode: 'always',
  locked: true,
  description:
    'Inspect or stop processes started with bash background: true. Use list for running and recently finished processes, output for the tail of a log, and stop to end a process and its children. Long-lived servers must use bash background: true, never a trailing `&`.',
  group: 'workspace',
  guideline:
    'Start a long-lived command such as a dev server with `bash` and `background: true`, not `&`; reuse its URL, and stop any process you no longer need with the `background` tool.',
  schema: backgroundSchema,
  execute: async (params, host) => {
    const sessionId = host.sessionId ?? ''

    if (params.action === 'list') {
      const processes = listBackground(sessionId)

      if (!processes.length) {
        return textResult('No background processes.')
      }

      return textResult(
        processes
          .map((process) =>
            [
              process.id,
              statusOf(process),
              process.pid ? `pid ${process.pid}` : '',
              elapsedOf(process.startedAt, process.endedAt),
              process.url ?? '',
              `— ${process.command}`,
            ]
              .filter(Boolean)
              .join(' '),
          )
          .join('\n'),
      )
    }

    const id = params.id?.trim()

    if (!id) {
      return textResult(`The "${params.action}" action needs a process id.`, true)
    }

    try {
      if (params.action === 'output') {
        const result = outputBackground(id, { sessionId, lines: params.lines })

        return textResult(
          `${result.process.id} ${statusOf(result.process)} — ${result.process.command}\n\n${result.output || '(no output)'}`,
        )
      }

      const stopped = await stopBackground(id, sessionId)
      const detail =
        stopped.status === 'running'
          ? `Stop requested for ${stopped.id}, but it is still running.`
          : `Stopped ${stopped.id} (${statusOf(stopped)}).`

      return textResult(`${detail}\nCommand: ${stopped.command}`)
    } catch (error) {
      return textResult(messageOf(error), true)
    }
  },
})
