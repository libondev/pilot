import type { ConnectionId } from '../../../shared/workspace/connections.js'
import type { ProcessHandle } from '../workspace/types.js'
import type { RemoteToolContext } from './remote-file-tools.js'
import type { AgentTool, AgentToolResult } from '@earendil-works/pi-agent-core'
import { posix as pathPosix } from 'node:path'
import { StringDecoder } from 'node:string_decoder'
import { messageOf } from '../../../shared/core/guards.js'
import {
  createGrepTool,
  DEFAULT_MAX_BYTES,
  formatSize,
  truncateHead,
  truncateLine,
} from '../pi-sdk.js'
import { RemoteError } from '../workspace/protocol.js'
import { shellQuote } from '../workspace/transports/helper-install.js'

const defaultLimit = 100
const grepMaxLineLength = 500
const noMatchesText = 'No matches found'

type RgData = {
  path?: { text?: string; bytes?: string }
  line_number?: number
  lines?: { text?: string; bytes?: string }
}

type RgEvent = {
  type?: string
  data?: RgData
}

const decodeRgText = (data: { text?: string; bytes?: string } | undefined): string => {
  if (typeof data?.text === 'string') {
    return data.text
  }

  if (typeof data?.bytes === 'string') {
    return Buffer.from(data.bytes, 'base64').toString('utf-8')
  }

  return ''
}

const abortedError = () => new Error('Operation aborted')

// Connections where rg was only found through the login shell PATH (e.g. ~/.local/bin).
const loginPathConnections = new Set<ConnectionId>()

const missingExecutable = (message: string) =>
  /not found|executable|command not found|没有那个文件|未找到/i.test(message)

const isMissingRg = (error: unknown) =>
  error instanceof RemoteError && (error.code === 'not_found' || missingExecutable(error.message))

const missingRgError = (message: string) =>
  new Error(
    `ripgrep (rg) is not available in this workspace (${message}). Install ripgrep in the remote environment to use grep.`,
  )

export const createRemoteGrepTool = (context: RemoteToolContext): AgentTool<any> => {
  const base = createGrepTool(context.cwd)

  return {
    ...base,
    execute: async (_toolCallId, rawParams, signal): Promise<AgentToolResult<unknown>> => {
      if (signal?.aborted) {
        throw abortedError()
      }

      const params = (rawParams ?? {}) as {
        pattern?: string
        path?: string
        glob?: string
        ignoreCase?: boolean
        literal?: boolean
        context?: number
        limit?: number
      }
      const pattern = typeof params.pattern === 'string' ? params.pattern : ''

      if (!pattern) {
        throw new Error('Grep tool input is invalid: pattern is required.')
      }

      const searchPath = typeof params.path === 'string' && params.path ? params.path : context.cwd
      const { connectionId, backend } = context
      let info

      try {
        info = await backend.fs.stat({ connectionId, path: searchPath })
      } catch (error) {
        if (error instanceof RemoteError && error.code === 'aborted') {
          throw abortedError()
        }

        throw new Error(`Path not found: ${searchPath}`)
      }

      const isDirectory = info.type === 'dir'
      const contextValue =
        params.context && params.context > 0
          ? Math.min(Math.floor(params.context), Number.MAX_SAFE_INTEGER)
          : 0
      const effectiveLimit = Math.max(1, Math.floor(params.limit ?? defaultLimit))
      const formatPath = (filePath: string) => {
        if (isDirectory) {
          const absolute = pathPosix.isAbsolute(filePath)
            ? pathPosix.normalize(filePath)
            : pathPosix.resolve(searchPath, filePath)
          const relativePath = pathPosix.relative(searchPath, absolute)

          if (
            relativePath &&
            !relativePath.startsWith('..') &&
            !pathPosix.isAbsolute(relativePath)
          ) {
            return relativePath
          }
        }

        return pathPosix.basename(filePath)
      }

      const args = ['--no-config', '--json', '--line-number', '--color=never', '--hidden']

      if (params.ignoreCase) {
        args.push('--ignore-case')
      }

      if (params.literal) {
        args.push('--fixed-strings')
      }

      if (params.glob) {
        args.push('--glob', params.glob.replace(/^(!?)(?:\.\/)+/, '$1'))
      }

      if (contextValue > 0) {
        args.push('--context', String(contextValue))
      }

      args.push('--', pattern, isDirectory ? '.' : searchPath)

      const cwd = isDirectory ? searchPath : pathPosix.dirname(searchPath) || '/'
      const spawnViaLogin = () =>
        backend.exec.spawn(connectionId, {
          cwd,
          mode: 'bash-login',
          command: `exec ${['rg', ...args].map(shellQuote).join(' ')}`,
        })
      let handle: ProcessHandle

      try {
        if (loginPathConnections.has(connectionId)) {
          handle = await spawnViaLogin()
        } else {
          try {
            handle = await backend.exec.spawn(connectionId, {
              cwd,
              mode: 'argv',
              program: 'rg',
              args,
            })
          } catch (error) {
            if (isMissingRg(error) && !signal?.aborted) {
              loginPathConnections.add(connectionId)
              handle = await spawnViaLogin()
            } else {
              throw error
            }
          }
        }
      } catch (error) {
        if (error instanceof RemoteError) {
          if (error.code === 'aborted' || signal?.aborted) {
            throw abortedError()
          }

          if (isMissingRg(error)) {
            throw missingRgError(error.message)
          }
        }

        throw error
      }

      let stderr = ''
      let lineBuffer = ''
      const decoder = new StringDecoder('utf8')
      let matchCount = 0
      let matchLimitReached = false
      let linesTruncated = false
      let limitHit = false
      let trailingContextEnd = 0
      let lastFile = ''
      let done = false
      let killedDueToLimit = false
      let outputBytes = 0
      let outputLineCount = 0
      const outputLines: string[] = []

      const pushLine = (
        filePath: string,
        lineNumber: number,
        lineText: string,
        isMatch: boolean,
      ) => {
        lastFile = filePath
        const relativePath = formatPath(filePath)
        const sanitized = lineText.replace(/\r?\n?$/, '')
        const { text: truncatedText, wasTruncated } = truncateLine(sanitized, grepMaxLineLength)

        if (wasTruncated) {
          linesTruncated = true
        }

        const line = isMatch
          ? `${relativePath}:${lineNumber}: ${truncatedText}`
          : `${relativePath}-${lineNumber}- ${truncatedText}`

        if (outputBytes - 1 <= DEFAULT_MAX_BYTES) {
          outputLines.push(line)
        }

        outputBytes += Buffer.byteLength(line, 'utf-8') + 1
        outputLineCount += 1
      }

      const finishDueToLimit = () => {
        if (done) {
          return
        }

        done = true
        killedDueToLimit = true
        void handle.kill('TERM').catch(() => undefined)
      }

      const consume = (line: string) => {
        if (done || !line.trim()) {
          return
        }

        let event: RgEvent

        try {
          event = JSON.parse(line) as RgEvent
        } catch {
          return
        }

        const isMatch = event.type === 'match'

        if (!isMatch && event.type !== 'context') {
          return
        }

        const filePath = decodeRgText(event.data?.path)
        const lineNumber = event.data?.line_number

        if (!filePath || typeof lineNumber !== 'number') {
          return
        }

        const lineText = decodeRgText(event.data?.lines)

        if (!limitHit) {
          pushLine(filePath, lineNumber, lineText, isMatch)

          if (!isMatch) {
            return
          }

          matchCount += 1

          if (matchCount >= effectiveLimit) {
            limitHit = true
            trailingContextEnd = lineNumber + contextValue
          }

          return
        }

        const inWindow = filePath === lastFile && lineNumber <= trailingContextEnd

        if (inWindow) {
          pushLine(filePath, lineNumber, lineText, false)
        }

        if (isMatch) {
          matchLimitReached = true
        }

        if (matchLimitReached && !(inWindow && lineNumber < trailingContextEnd)) {
          finishDueToLimit()
        }
      }

      const consumeText = (text: string) => {
        lineBuffer += text
        let start = 0

        for (;;) {
          const newline = lineBuffer.indexOf('\n', start)

          if (newline === -1) {
            if (start > 0) {
              lineBuffer = lineBuffer.slice(start)
            }

            return
          }

          consume(lineBuffer.slice(start, newline))
          start = newline + 1

          if (done) {
            lineBuffer = ''
            return
          }
        }
      }

      const maxStderrBytes = 64 * 1024
      const unsubscribe = handle.onOutput((stream, chunk) => {
        if (stream === 'stdout') {
          consumeText(decoder.write(chunk))
          return
        }

        if (stderr.length < maxStderrBytes) {
          stderr += chunk.toString('utf8').slice(0, maxStderrBytes - stderr.length)
        }
      })

      let aborted = false
      const onAbort = () => {
        aborted = true
        void handle.kill('TERM').catch(() => undefined)
      }

      if (signal) {
        if (signal.aborted) {
          onAbort()
        } else {
          signal.addEventListener('abort', onAbort, { once: true })
        }
      }

      let waitError: unknown
      let exit: { exitCode: number | null; signal: string | null } | undefined

      try {
        exit = await handle.wait()
      } catch (error) {
        waitError = error
      }

      unsubscribe()
      signal?.removeEventListener('abort', onAbort)
      consumeText(decoder.end())

      if (lineBuffer) {
        consume(lineBuffer)
      }

      if (aborted || signal?.aborted) {
        throw abortedError()
      }

      if (waitError) {
        if (waitError instanceof RemoteError) {
          if (isMissingRg(waitError)) {
            throw missingRgError(waitError.message)
          }

          throw new Error(waitError.message)
        }

        throw waitError instanceof Error ? waitError : new Error(messageOf(waitError))
      }

      if (!killedDueToLimit && exit && exit.exitCode !== 0 && exit.exitCode !== 1) {
        const errorMessage =
          stderr.trim() || `ripgrep exited with code ${exit.exitCode ?? 'unknown'}`

        if (exit.exitCode === 127 || missingExecutable(errorMessage)) {
          throw missingRgError(errorMessage)
        }

        throw new Error(errorMessage)
      }

      if (matchCount === 0) {
        return { content: [{ type: 'text', text: noMatchesText }], details: undefined }
      }

      const rawOutput = outputLines.join('\n')
      const truncation = truncateHead(rawOutput, { maxLines: Number.MAX_SAFE_INTEGER })

      truncation.totalLines = outputLineCount
      truncation.totalBytes = outputBytes - 1

      let output = truncation.content
      const details: Record<string, unknown> = {}
      const notices: string[] = []

      if (matchLimitReached) {
        notices.push(
          `${effectiveLimit} matches limit reached. Use limit=${effectiveLimit * 2} for more, or refine pattern`,
        )
        details.matchLimitReached = effectiveLimit
      }

      if (truncation.truncated) {
        notices.push(`${formatSize(DEFAULT_MAX_BYTES)} limit reached`)
        details.truncation = truncation
      }

      if (linesTruncated) {
        notices.push(
          `Some lines truncated to ${grepMaxLineLength} chars. Use read tool to see full lines`,
        )
        details.linesTruncated = true
      }

      if (notices.length > 0) {
        output += `\n\n[${notices.join('. ')}]`
      }

      return {
        content: [{ type: 'text', text: output }],
        details: Object.keys(details).length > 0 ? details : undefined,
      }
    },
  }
}
