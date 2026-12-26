import type { PilotWriteOperations } from './pilot-file-tools.js'
import type { AgentTool } from '@earendil-works/pi-agent-core'
import type { EditOperations, ReadOperations } from '@earendil-works/pi-coding-agent'
import { constants } from 'node:fs'
import {
  access as fsAccess,
  mkdir as fsMkdir,
  open as fsOpen,
  readFile as fsReadFile,
  writeFile as fsWriteFile,
} from 'node:fs/promises'
import { isAbsolute, resolve } from 'node:path'
import { localConnectionId } from '../../../shared/workspace/connections.js'
import { detectImageFormat } from '../images/detect.js'
import { withFileMutationQueue } from './file-mutation-queue.js'
import {
  createPilotEditTool as createGuardedEditTool,
  createPilotReadTool as createGuardedReadTool,
  createPilotWriteTool as createGuardedWriteTool,
} from './pilot-file-tools.js'

export { appendToolNote } from './pilot-file-tools.js'

/**
 * Pilot's safeguards around pi's `read`, `edit` and `write` tools:
 * - binary (NUL-containing) and non-UTF-8 files are surfaced on `read`, rejected on `edit` (no
 *   silent corruption or retry loop), and protected against garbled `\uFFFD` overwrites on `write`;
 * - `write` preserves an existing UTF-8 file's BOM and dominant CRLF/LF line endings;
 * - `edit` normalizes argument quirks (`oldString`/`newString`, stringified or single `edits`),
 *   adds line numbers for duplicates, indentation/closest-match hints for misses, clearer
 *   no-change errors, and a line-numbered notice when fuzzy matching ran.
 */

async function* readLocalFileChunks(path: string): AsyncIterable<Uint8Array> {
  const handle = await fsOpen(path, 'r')

  try {
    const stats = await handle.stat()
    const end = stats.isFile() && stats.size > 0 ? stats.size - 1 : undefined

    for await (const chunk of handle.createReadStream({ end, autoClose: false })) {
      yield typeof chunk === 'string' ? Buffer.from(chunk) : chunk
    }
  } finally {
    await handle.close()
  }
}

const detectLocalImageMimeType = async (path: string): Promise<string | null> => {
  const handle = await fsOpen(path, 'r')

  try {
    const header = Buffer.alloc(64)
    const { bytesRead } = await handle.read(header, 0, header.length, 0)
    const view = header.subarray(0, bytesRead)

    // PNG needs scanning chunks up to acTL or IDAT to exclude APNG.
    if (
      bytesRead >= 8 &&
      view[0] === 0x89 &&
      view[1] === 0x50 &&
      view[2] === 0x4e &&
      view[3] === 0x47
    ) {
      const scan = Buffer.alloc(64 * 1024)
      const rest = await handle.read(scan, 0, scan.length, 0)

      return detectImageFormat(scan.subarray(0, rest.bytesRead)) ?? null
    }

    return detectImageFormat(view) ?? null
  } finally {
    await handle.close()
  }
}

const localReadOperations: ReadOperations = {
  access: (path) => fsAccess(path, constants.R_OK),
  readFile: (path) => fsReadFile(path),
  createReadStream: (path) => readLocalFileChunks(path),
  detectImageMimeType: detectLocalImageMimeType,
}

const localEditOperations: EditOperations = {
  access: (path) => fsAccess(path, constants.R_OK | constants.W_OK),
  readFile: (path) => fsReadFile(path),
  writeFile: (path, content) => fsWriteFile(path, content, 'utf-8'),
}

const localWriteOperations: PilotWriteOperations = {
  mkdir: async (dir) => {
    await fsMkdir(dir, { recursive: true })
  },
  readFile: (path) => fsReadFile(path),
  writeFile: (path, content) => fsWriteFile(path, content, 'utf-8'),
}

const withLocalMutationQueue = (cwd: string, tool: AgentTool<any>): AgentTool<any> => {
  const execute = tool.execute

  return {
    ...tool,
    execute: (toolCallId, params, signal, onUpdate) => {
      const rawPath = (params as { path?: unknown } | undefined)?.path

      if (typeof rawPath !== 'string' || !rawPath.trim()) {
        return execute(toolCallId, params, signal, onUpdate)
      }

      return withFileMutationQueue(
        { connectionId: localConnectionId, path: resolve(cwd, rawPath) },
        () => execute(toolCallId, params, signal, onUpdate),
      )
    },
  }
}

export const createPilotReadTool = (cwd: string): AgentTool<any> =>
  createGuardedReadTool(cwd, localReadOperations, (path) =>
    isAbsolute(path) ? path : resolve(cwd, path),
  )

export const createPilotEditTool = (cwd: string): AgentTool<any> =>
  withLocalMutationQueue(cwd, createGuardedEditTool(cwd, localEditOperations))

export const createPilotWriteTool = (cwd: string): AgentTool<any> =>
  withLocalMutationQueue(cwd, createGuardedWriteTool(cwd, localWriteOperations))
