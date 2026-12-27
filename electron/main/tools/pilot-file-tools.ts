import type { IndentationRepair } from './edit-diagnostics.js'
import type { AgentTool, AgentToolResult } from '@earendil-works/pi-agent-core'
import type {
  EditOperations,
  ReadOperations,
  WriteOperations,
} from '@earendil-works/pi-coding-agent'
import { AsyncLocalStorage } from 'node:async_hooks'
import { detectImageFormat } from '../images/detect.js'
import { DEFAULT_IMAGE_LIMITS, fitImage } from '../images/index.js'
import { createEditTool, createReadTool, createWriteTool } from '../pi-sdk.js'
import {
  editsOf,
  fuzzyMatchNote,
  normalizeEditArgs,
  notFoundEditIndex,
  repairIndentation,
  rewriteEditError,
} from './edit-diagnostics.js'
import { ByteSample, inspectTextBytes, preserveExistingFormat } from './file-encoding.js'

type CallCapture = {
  sample?: ByteSample
  signal?: AbortSignal
  readPath?: string
  readBytes?: number
  editContent?: string
  writeNote?: string
}

const fileToolCapture = new AsyncLocalStorage<CallCapture>()

export const currentFileSignal = (): AbortSignal | undefined => fileToolCapture.getStore()?.signal

/** Detects image MIME type using a 64-byte header probe, expanding to 64 KiB for PNG chunks. */
export const detectImageMime = async (
  readHead: (bytes: number) => Promise<Uint8Array>,
): Promise<string | null> => {
  const view = await readHead(64)

  // PNG needs scanning chunks up to acTL or IDAT to exclude APNG.
  if (
    view.byteLength >= 8 &&
    view[0] === 0x89 &&
    view[1] === 0x50 &&
    view[2] === 0x4e &&
    view[3] === 0x47
  ) {
    return detectImageFormat(await readHead(64 * 1024)) ?? null
  }

  return detectImageFormat(view) ?? null
}

/**
 * Appends a note after a tool's output so `read`'s line numbers never shift, and keeps string
 * `structuredContent` (used by codemode scripts) in sync.
 */
export const appendToolNote = (
  result: AgentToolResult<any>,
  note: string,
): AgentToolResult<any> => {
  const content = [...result.content]
  const last = content.at(-1)

  if (last?.type === 'text') {
    content[content.length - 1] = { ...last, text: `${last.text}\n\n${note}` }
  } else {
    content.push({ type: 'text', text: note })
  }

  const structuredContent =
    typeof result.structuredContent === 'string'
      ? `${result.structuredContent}\n\n${note}`
      : result.structuredContent

  return {
    ...result,
    content,
    ...(structuredContent !== undefined ? { structuredContent } : {}),
  }
}

const identityPath = (path: string) => path

export const createPilotReadTool = (
  cwd: string,
  operations: ReadOperations,
  normalizePath: (path: string) => string = identityPath,
): AgentTool<any> => {
  const ops: ReadOperations = {
    access: (path) => operations.access(normalizePath(path)),
    readFile: async (rawPath) => {
      const path = normalizePath(rawPath)
      const buffer = await operations.readFile(path)
      const state = fileToolCapture.getStore()

      if (state) {
        state.readPath = path
        state.readBytes = buffer.byteLength
        state.sample?.push(buffer)
      }

      return buffer
    },
    createReadStream: operations.createReadStream
      ? async function* (rawPath, options) {
          const path = normalizePath(rawPath)
          const state = fileToolCapture.getStore()

          if (state) {
            state.readPath = path
          }

          let bytes = 0

          for await (const chunk of operations.createReadStream!(path, options)) {
            bytes += chunk.byteLength

            if (state) {
              state.readBytes = bytes
              state.sample?.push(chunk)
            }

            yield chunk
          }
        }
      : undefined,
    ...(operations.detectImageMimeType
      ? {
          detectImageMimeType: (path: string) =>
            operations.detectImageMimeType!(normalizePath(path)),
        }
      : {}),
  }
  const tool = createReadTool(cwd, { operations: ops })

  return {
    ...tool,
    execute: (toolCallId, params, signal, onUpdate) =>
      fileToolCapture.run({ sample: new ByteSample(), signal }, async () => {
        const rawPath = (params as { path?: unknown } | undefined)?.path

        if (typeof rawPath === 'string' && rawPath.trim() && ops.detectImageMimeType) {
          if (signal?.aborted) {
            throw new Error('Operation aborted')
          }

          let mimeType: string | null | undefined

          try {
            mimeType = await ops.detectImageMimeType(rawPath)
          } catch {
            mimeType = null
          }

          if (mimeType) {
            const bytes = await ops.readFile(rawPath)

            if (signal?.aborted) {
              throw new Error('Operation aborted')
            }

            // Prepare images with pi-images directly so pi-coding-agent never loads Photon.
            const fitted = await fitImage(bytes, mimeType, DEFAULT_IMAGE_LIMITS)

            if (fitted.kind === 'omitted') {
              const textNote = `Read image file ${rawPath} [${mimeType}]\n${fitted.note}`

              return {
                content: [{ type: 'text' as const, text: textNote }],
                details: undefined,
                structuredContent: textNote,
              }
            }

            const lines = [`Read image file ${rawPath} [${fitted.image.mimeType}]`, ...fitted.notes]
            const noteText = lines.join('\n')

            return {
              content: [
                { type: 'text' as const, text: noteText },
                {
                  type: 'image' as const,
                  data: fitted.image.data,
                  mimeType: fitted.image.mimeType,
                },
              ],
              details: undefined,
              structuredContent: {
                type: 'image' as const,
                data: fitted.image.data,
                mimeType: fitted.image.mimeType,
                note: noteText,
              },
            }
          }
        }

        const result = await tool.execute(toolCallId, params, signal, onUpdate)

        if (result.content.some((block) => block.type === 'image')) {
          return result
        }

        const state = fileToolCapture.getStore()
        const inspected = state?.sample?.inspect()

        if (!inspected || inspected.kind === 'utf8') {
          return result
        }

        if (inspected.kind === 'binary') {
          const rawPath = (params as { path?: unknown } | undefined)?.path
          const target = state?.readPath ?? (typeof rawPath === 'string' ? rawPath : '')
          const size = state?.readBytes !== undefined ? `${state.readBytes} bytes, ` : ''
          const summary = `[Binary file: ${target} (${size}contains NUL byte at offset ${inspected.nulOffset}). Do not use edit on binary files; inspect with a script or hex tool if needed.]`

          return {
            content: [{ type: 'text' as const, text: summary }],
            details: undefined,
            structuredContent: summary,
          }
        }

        return appendToolNote(
          result,
          `[Encoding warning: file is not valid UTF-8 (detected ${inspected.label}). Characters shown as U+FFFD are decoding errors; do not use edit on this file until it is transcoded to UTF-8.]`,
        )
      }),
  }
}

type EditParams = { edits?: unknown; path?: unknown }

const withRepairedEdit = (params: EditParams, index: number, repair: IndentationRepair) => ({
  ...params,
  edits: editsOf(params).map((entry, at) =>
    at === index ? { oldText: repair.oldText, newText: repair.newText } : entry,
  ),
})

export const createPilotEditTool = (
  cwd: string,
  operations: EditOperations,
  normalizePath: (path: string) => string = identityPath,
): AgentTool<any> => {
  const ops: EditOperations = {
    access: (path) => operations.access(normalizePath(path)),
    readFile: async (rawPath) => {
      const path = normalizePath(rawPath)
      const buffer = await operations.readFile(path)
      const inspected = inspectTextBytes(buffer)

      if (inspected.kind === 'binary') {
        throw new Error(
          `Cannot edit ${path}: file is binary (contains NUL byte at offset ${inspected.nulOffset}). Edit only supports UTF-8 text files; use a script or dedicated binary tool instead.`,
        )
      }

      if (inspected.kind === 'non-utf8') {
        throw new Error(
          `Cannot edit ${path}: file encoding is ${inspected.label}, not UTF-8. Edit only supports UTF-8 files (editing would corrupt non-UTF-8 bytes); transcode the file to UTF-8 first or use a script.`,
        )
      }

      const state = fileToolCapture.getStore()

      if (state) {
        const text = buffer.toString('utf-8')
        state.editContent = text.startsWith('\ufeff') ? text.slice(1) : text
      }

      return buffer
    },
    writeFile: (path, content) => operations.writeFile(normalizePath(path), content),
  }
  const tool = createEditTool(cwd, { operations: ops })

  return {
    ...tool,
    description: `${tool.description} Edits are all-or-nothing: if any edit fails, the file is unchanged. UTF-8 text only; matches with LF and preserves existing CRLF line endings and UTF-8 BOM. Give the smallest unique oldText that covers the change; a leading-indentation difference still matches and newText is shifted to the file's indentation.`,
    execute: (toolCallId, params, signal, onUpdate) => {
      if (signal?.aborted) {
        return Promise.reject(new Error('Operation aborted'))
      }

      const prepared = normalizeEditArgs(params) as typeof params

      return fileToolCapture.run({ signal }, async () => {
        let current = prepared
        const repairedLines: number[] = []
        const attempted = new Set<number>()

        for (;;) {
          try {
            const result = await tool.execute(toolCallId, current, signal, onUpdate)
            const before = fileToolCapture.getStore()?.editContent
            const notes = [
              before ? fuzzyMatchNote(before, current) : null,
              repairedLines.length > 0
                ? `[Note: matched ${repairedLines.length === 1 ? `line ${repairedLines[0]}` : `lines ${repairedLines.join(', ')}`} after ignoring leading indentation; newText was re-indented to the file.]`
                : null,
            ].filter((note): note is string => note !== null)

            return notes.reduce((output, note) => appendToolNote(output, note), result)
          } catch (error) {
            const before = fileToolCapture.getStore()?.editContent ?? null
            const index = error instanceof Error ? notFoundEditIndex(error.message) : null
            const edit = index === null ? undefined : editsOf(current)[index]

            if (before && index !== null && edit && !attempted.has(index)) {
              attempted.add(index)
              const repair = repairIndentation(before, edit.oldText, edit.newText)

              if (repair) {
                repairedLines.push(repair.line)
                current = withRepairedEdit(current, index, repair)
                continue
              }
            }

            if (error instanceof Error) {
              const rewritten = rewriteEditError(error.message, current, before)

              if (rewritten !== error.message) {
                throw new Error(rewritten)
              }
            }

            throw error
          }
        }
      })
    },
  }
}

export type PilotWriteOperations = {
  mkdir: (dir: string) => Promise<void>
  readFile: (path: string) => Promise<Buffer>
  writeFile: (path: string, content: string, options: { createMode: number }) => Promise<void>
}

export const createPilotWriteTool = (
  cwd: string,
  operations: PilotWriteOperations,
  normalizePath: (path: string) => string = identityPath,
): AgentTool<any> => {
  const ops: WriteOperations = {
    mkdir: (dir) => operations.mkdir(normalizePath(dir)),
    writeFile: async (rawPath, content) => {
      const path = normalizePath(rawPath)
      let existing: Buffer | null = null

      try {
        existing = await operations.readFile(path)
      } catch (error) {
        // New file or unreadable path (for example EISDIR): fall through to writing.
        if (error instanceof Error && error.message === 'Operation aborted') {
          throw error
        }
      }

      let output = content

      if (existing) {
        const inspected = inspectTextBytes(existing)

        if (inspected.kind === 'utf8') {
          output = preserveExistingFormat(existing, content, inspected)
        } else {
          const label =
            inspected.kind === 'binary'
              ? `binary (contains NUL byte at offset ${inspected.nulOffset})`
              : inspected.label

          // A model writing back `read` output on a non-UTF-8 file carries U+FFFD replacement chars.
          if (content.includes('\ufffd')) {
            throw new Error(
              `Refusing to overwrite ${path}: existing file is ${label} (not UTF-8 text) and the new content contains U+FFFD replacement characters, which would corrupt the file. Transcode it with a script instead.`,
            )
          }

          const state = fileToolCapture.getStore()

          if (state) {
            state.writeNote = `[Encoding note: overwrote existing ${label} file as UTF-8.]`
          }
        }
      }

      await operations.writeFile(path, output, {
        createMode: existing === null && output.startsWith('#!') ? 0o755 : 0o644,
      })
    },
  }
  const tool = createWriteTool(cwd, { operations: ops })

  return {
    ...tool,
    description: `${tool.description} Writes UTF-8 (LF for new files; preserves BOM and dominant CRLF/LF line endings when overwriting an existing UTF-8 file).`,
    execute: (toolCallId, params, signal, onUpdate) =>
      fileToolCapture.run({ signal }, async () => {
        const result = await tool.execute(toolCallId, params, signal, onUpdate)
        const note = fileToolCapture.getStore()?.writeNote

        return note ? appendToolNote(result, note) : result
      }),
  }
}
