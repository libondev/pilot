import type { ConnectionId } from '../../../shared/workspace/connections.js'
import type { WorkspaceBackend } from '../workspace/types.js'
import type { PilotWriteOperations } from './pilot-file-tools.js'
import type { AgentTool, AgentToolResult } from '@earendil-works/pi-agent-core'
import type { EditOperations, ReadOperations } from '@earendil-works/pi-coding-agent'
import { posix } from 'node:path'
import { createLsTool, DEFAULT_MAX_BYTES, formatSize, truncateHead } from '../pi-sdk.js'
import { RemoteError } from '../workspace/protocol.js'
import { withFileMutationQueue } from './file-mutation-queue.js'
import {
  createPilotEditTool,
  createPilotReadTool,
  createPilotWriteTool,
  currentFileSignal,
} from './pilot-file-tools.js'

export type RemoteToolContext = {
  connectionId: ConnectionId
  backend: WorkspaceBackend
  cwd: string
}

type RemoteLocation = { connectionId: ConnectionId; path: string }

const locationOf = (connectionId: ConnectionId, path: string): RemoteLocation => ({
  connectionId,
  path,
})

/** Pi resolves paths with the host's `node:path`; map its Windows drive prefix back to POSIX. */
export const remotePathOf = (resolved: string): string => {
  const unix = resolved.replaceAll('\\', '/')

  return /^[A-Za-z]:\//.test(unix) ? unix.slice(2) : unix
}

const readMaxBytes = 64 * 1024 * 1024
const streamChunkBytes = 1024 * 1024

const abortError = () => new Error('Operation aborted')

const abortIf = (signal?: AbortSignal) => {
  if (signal?.aborted) {
    throw abortError()
  }
}

const mapAbort = (error: unknown): never => {
  if (error instanceof RemoteError && error.code === 'aborted') {
    throw abortError()
  }

  throw error
}

export const imageMimeOf = (buffer: Buffer): string | null => {
  if (
    buffer.length >= 8 &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47
  ) {
    return 'image/png'
  }

  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return 'image/jpeg'
  }

  if (buffer.length >= 6 && buffer.subarray(0, 6).toString('latin1').startsWith('GIF8')) {
    return 'image/gif'
  }

  if (
    buffer.length >= 12 &&
    buffer.subarray(0, 4).toString('latin1') === 'RIFF' &&
    buffer.subarray(8, 12).toString('latin1') === 'WEBP'
  ) {
    return 'image/webp'
  }

  if (buffer.length >= 2 && buffer[0] === 0x42 && buffer[1] === 0x4d) {
    return 'image/bmp'
  }

  return null
}

const readRemoteFile = (context: RemoteToolContext, path: string): Promise<Buffer> =>
  context.backend.fs
    .readFile(locationOf(context.connectionId, path), {
      signal: currentFileSignal(),
      maxBytes: readMaxBytes,
    })
    .catch(mapAbort)

async function* streamRemoteFile(
  context: RemoteToolContext,
  path: string,
  signal?: AbortSignal,
): AsyncIterable<Uint8Array> {
  const location = locationOf(context.connectionId, path)
  let offset = 0

  for (;;) {
    if (signal?.aborted) {
      throw abortError()
    }

    const chunk = await context.backend.fs
      .readRange(location, offset, streamChunkBytes, signal)
      .catch(mapAbort)

    if (!chunk.length) {
      return
    }

    offset += chunk.length

    if (offset > readMaxBytes) {
      throw new RemoteError('unsupported', `File is larger than ${readMaxBytes} bytes: ${path}`)
    }

    yield chunk

    if (chunk.length < streamChunkBytes) {
      return
    }
  }
}

const remoteReadOperations = (context: RemoteToolContext): ReadOperations => ({
  access: async () => undefined,
  readFile: (path) => readRemoteFile(context, path),
  createReadStream: (path, options) => streamRemoteFile(context, path, options.signal),
  detectImageMimeType: async (path) => {
    try {
      const head = await context.backend.fs.readRange(
        locationOf(context.connectionId, path),
        0,
        16,
        currentFileSignal(),
      )

      return imageMimeOf(head)
    } catch (error) {
      if (error instanceof RemoteError && error.code === 'aborted') {
        throw abortError()
      }

      // Let the following read report a missing or unreadable file.
      return null
    }
  },
})

const remoteEditOperations = (context: RemoteToolContext): EditOperations => ({
  access: async (path) => {
    try {
      const info = await context.backend.fs.stat(locationOf(context.connectionId, path))

      if (info.type !== 'file') {
        throw Object.assign(new Error('Not a file'), { code: 'is_dir' })
      }
    } catch (error) {
      if (error instanceof RemoteError) {
        const code =
          error.code === 'not_found' || error.code === 'not_dir'
            ? 'ENOENT'
            : error.code === 'permission'
              ? 'EACCES'
              : error.code

        if (code === 'aborted') {
          throw abortError()
        }

        throw Object.assign(new Error(error.message), { code })
      }

      throw error
    }
  },
  readFile: (path) => readRemoteFile(context, path),
  writeFile: (path, content) =>
    context.backend.fs
      .writeFile(locationOf(context.connectionId, path), Buffer.from(content, 'utf-8'), {
        signal: currentFileSignal(),
        preserveMode: true,
      })
      .then(() => undefined)
      .catch(mapAbort),
})

const remoteWriteOperations = (context: RemoteToolContext): PilotWriteOperations => ({
  mkdir: async (dir) => {
    await context.backend.fs.mkdir(locationOf(context.connectionId, dir), { recursive: true })
  },
  readFile: (path) => readRemoteFile(context, path),
  writeFile: async (path, content, options) => {
    await context.backend.fs
      .writeFile(locationOf(context.connectionId, path), Buffer.from(content, 'utf-8'), {
        signal: currentFileSignal(),
        createMode: options.createMode,
      })
      .catch(mapAbort)
  },
})

const withRemoteMutationQueue = (
  context: RemoteToolContext,
  tool: AgentTool<any>,
): AgentTool<any> => {
  const execute = tool.execute

  return {
    ...tool,
    execute: (toolCallId, params, signal, onUpdate) => {
      const rawPath = (params as { path?: unknown } | undefined)?.path

      if (typeof rawPath !== 'string' || !rawPath.trim()) {
        return execute(toolCallId, params, signal, onUpdate)
      }

      return withFileMutationQueue(
        {
          connectionId: context.connectionId,
          path: posix.resolve(context.cwd, remotePathOf(rawPath)),
        },
        () => execute(toolCallId, params, signal, onUpdate),
        { backend: context.backend },
      )
    },
  }
}

export const createRemoteReadTool = (context: RemoteToolContext): AgentTool<any> =>
  createPilotReadTool(context.cwd, remoteReadOperations(context), remotePathOf)

export const createRemoteWriteTool = (context: RemoteToolContext): AgentTool<any> =>
  withRemoteMutationQueue(
    context,
    createPilotWriteTool(context.cwd, remoteWriteOperations(context), remotePathOf),
  )

export const createRemoteEditTool = (context: RemoteToolContext): AgentTool<any> =>
  withRemoteMutationQueue(
    context,
    createPilotEditTool(context.cwd, remoteEditOperations(context), remotePathOf),
  )

export const createRemoteLsTool = (context: RemoteToolContext): AgentTool<any> => {
  const base = createLsTool(context.cwd)
  const defaultLimit = 500

  return {
    ...base,
    execute: async (_toolCallId, rawParams, signal): Promise<AgentToolResult<unknown>> => {
      abortIf(signal)
      const params = (rawParams ?? {}) as { path?: string; limit?: number }
      const dirPath = typeof params.path === 'string' && params.path ? params.path : context.cwd
      const location = locationOf(context.connectionId, dirPath)
      const effectiveLimit = Math.max(1, Math.floor(params.limit ?? defaultLimit))

      const info = await context.backend.fs.stat(location).catch((error) => {
        if (error instanceof RemoteError && error.code === 'not_found') {
          return null
        }

        throw error
      })

      if (!info) {
        throw new Error(`Path not found: ${dirPath}`)
      }

      if (info.type !== 'dir') {
        throw new Error(`Not a directory: ${dirPath}`)
      }

      let entries

      try {
        entries = await context.backend.fs.list(location)
      } catch (error) {
        throw new Error(
          `Cannot read directory: ${error instanceof Error ? error.message : String(error)}`,
        )
      }

      abortIf(signal)

      const names = entries
        .map((entry) => entry.name)
        .sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()))
      const byName = new Map(entries.map((entry) => [entry.name, entry]))
      const results: string[] = []
      let entryLimitReached = false

      for (const name of names) {
        if (results.length >= effectiveLimit) {
          entryLimitReached = true
          break
        }

        results.push(`${name}${byName.get(name)?.type === 'dir' ? '/' : ''}`)
      }

      if (results.length === 0) {
        return { content: [{ type: 'text', text: '(empty directory)' }], details: undefined }
      }

      const rawOutput = results.join('\n')
      const truncation = truncateHead(rawOutput, { maxLines: Number.MAX_SAFE_INTEGER })
      let output = truncation.content
      const details: Record<string, unknown> = {}
      const notices: string[] = []

      if (entryLimitReached) {
        notices.push(
          `${effectiveLimit} entries limit reached. Use limit=${effectiveLimit * 2} for more`,
        )
        details.entryLimitReached = effectiveLimit
      }

      if (truncation.truncated) {
        notices.push(`${formatSize(DEFAULT_MAX_BYTES)} limit reached`)
        details.truncation = truncation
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
