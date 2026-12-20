import type { ConnectionId } from '../../../shared/workspace/connections.js'
import type { WorkspaceBackend } from '../workspace/types.js'
import type { AgentTool, AgentToolResult } from '@earendil-works/pi-agent-core'
import {
  createEditTool,
  createLsTool,
  createReadTool,
  createWriteTool,
  DEFAULT_MAX_BYTES,
  formatSize,
  truncateHead,
} from '@earendil-works/pi-coding-agent'
import { posix as pathPosix } from 'node:path'
import { RemoteError } from '../workspace/protocol.js'
import {
  editsOf,
  fuzzyMatchNote,
  normalizeEditArgs,
  notFoundEditIndex,
  repairIndentation,
  rewriteEditError,
} from './edit-diagnostics.js'
import { inspectTextBytes, preserveExistingFormat } from './file-encoding.js'
import { appendToolNote } from './file-tools.js'

export type RemoteToolContext = {
  connectionId: ConnectionId
  backend: WorkspaceBackend
  cwd: string
}

type RemoteLocation = { connectionId: ConnectionId; path: string }

type EditParams = { path?: string; edits?: unknown }

const locationOf = (connectionId: ConnectionId, path: string): RemoteLocation => ({
  connectionId,
  path,
})

const abortIf = (signal?: AbortSignal) => {
  if (signal?.aborted) {
    throw new Error('Operation aborted')
  }
}

const readMaxBytes = 64 * 1024 * 1024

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

export const createRemoteReadTool = (context: RemoteToolContext): AgentTool<any> => {
  const base = createReadTool(context.cwd)

  return {
    ...base,
    execute: async (_toolCallId, rawParams, signal): Promise<AgentToolResult<unknown>> => {
      abortIf(signal)
      const { path, offset, limit } = (rawParams ?? {}) as {
        path: string
        offset?: number
        limit?: number
      }

      if (typeof path !== 'string' || !path) {
        throw new Error('Read tool input is invalid: path is required.')
      }

      const location = locationOf(context.connectionId, path)
      let buffer: Buffer

      try {
        buffer = await context.backend.fs.readFile(location, { signal, maxBytes: readMaxBytes })
      } catch (error) {
        if (error instanceof RemoteError && error.code === 'aborted') {
          throw new Error('Operation aborted')
        }

        throw error
      }

      abortIf(signal)

      const mimeType = imageMimeOf(buffer)

      if (mimeType) {
        const note = `Read image file [${mimeType}]`
        const data = buffer.toString('base64')
        const content = [
          { type: 'text' as const, text: note },
          { type: 'image' as const, data, mimeType },
        ]

        return {
          content,
          details: undefined,
          structuredContent: { type: 'image', data, mimeType, note },
        }
      }

      const inspected = inspectTextBytes(buffer)

      if (inspected.kind === 'binary') {
        const summary = `[Binary file: ${path} (${buffer.byteLength} bytes, contains NUL byte at offset ${inspected.nulOffset}). Do not use edit on binary files; inspect with a script or hex tool if needed.]`

        return {
          content: [{ type: 'text', text: summary }],
          details: undefined,
          structuredContent: summary,
        }
      }

      const allLines = buffer.toString('utf-8').split('\n')
      const startLine = offset ? Math.max(0, offset - 1) : 0
      const endLine = limit === undefined ? undefined : Math.min(startLine + limit, allLines.length)
      const selected = allLines.slice(startLine, endLine).join('\n')
      const truncation = truncateHead(selected)
      const firstLineBytes = truncation.firstLineExceedsLimit
        ? Buffer.byteLength(allLines[startLine] ?? '', 'utf-8')
        : 0

      if (startLine >= allLines.length) {
        throw new Error(`Offset ${offset} is beyond end of file (${allLines.length} lines total)`)
      }

      const totalFileLines = allLines.length
      const startLineDisplay = startLine + 1
      const userLimitedLines =
        limit === undefined ? undefined : Math.min(startLine + limit, totalFileLines) - startLine
      let outputText: string

      if (truncation.firstLineExceedsLimit) {
        const firstLineSize = formatSize(firstLineBytes)
        outputText = `[Line ${startLineDisplay} is ${firstLineSize}, exceeds ${formatSize(DEFAULT_MAX_BYTES)} limit. Use bash: sed -n '${startLineDisplay}p' ${path} | head -c ${DEFAULT_MAX_BYTES}]`
      } else if (truncation.truncated) {
        const endLineDisplay = startLineDisplay + truncation.outputLines - 1
        const nextOffset = endLineDisplay + 1
        outputText = truncation.content

        if (truncation.truncatedBy === 'lines') {
          outputText += `\n\n[Showing lines ${startLineDisplay}-${endLineDisplay} of ${totalFileLines}. Use offset=${nextOffset} to continue.]`
        } else {
          outputText += `\n\n[Showing lines ${startLineDisplay}-${endLineDisplay} of ${totalFileLines} (${formatSize(DEFAULT_MAX_BYTES)} limit). Use offset=${nextOffset} to continue.]`
        }
      } else if (userLimitedLines !== undefined && startLine + userLimitedLines < totalFileLines) {
        const remaining = totalFileLines - (startLine + userLimitedLines)
        const nextOffset = startLine + userLimitedLines + 1
        outputText = `${truncation.content}\n\n[${remaining} more lines in file. Use offset=${nextOffset} to continue.]`
      } else {
        outputText = truncation.content
      }

      const result: AgentToolResult<unknown> = {
        content: [{ type: 'text', text: outputText }],
        details: truncation.truncated ? { truncation } : undefined,
        structuredContent: outputText,
      }

      if (inspected.kind === 'non-utf8') {
        return appendToolNote(
          result,
          `[Encoding warning: file is not valid UTF-8 (detected ${inspected.label}). Characters shown as U+FFFD are decoding errors; do not use edit on this file until it is transcoded to UTF-8.]`,
        )
      }

      return result
    },
  }
}

export const createRemoteWriteTool = (context: RemoteToolContext): AgentTool<any> => {
  const base = createWriteTool(context.cwd)

  return {
    ...base,
    description: `${base.description} Writes UTF-8 (LF for new files; preserves BOM and dominant CRLF/LF line endings when overwriting an existing UTF-8 file).`,
    execute: async (_toolCallId, rawParams, signal): Promise<AgentToolResult<unknown>> => {
      abortIf(signal)
      const { path, content } = (rawParams ?? {}) as { path: string; content: string }

      if (typeof path !== 'string' || !path) {
        throw new Error('Write tool input is invalid: path is required.')
      }

      const location = locationOf(context.connectionId, path)
      const dir = pathPosix.dirname(path)

      if (dir && dir !== path) {
        await context.backend.fs.mkdir(locationOf(context.connectionId, dir), { recursive: true })
      }

      abortIf(signal)

      let existing: Buffer | null = null

      try {
        existing = await context.backend.fs.readFile(location, { signal, maxBytes: readMaxBytes })
      } catch (error) {
        if (error instanceof RemoteError && error.code === 'aborted') {
          throw new Error('Operation aborted')
        }

        existing = null
      }

      let output = content
      let note: string | undefined

      if (existing) {
        const inspected = inspectTextBytes(existing)

        if (inspected.kind === 'utf8') {
          output = preserveExistingFormat(existing, content, inspected)
        } else {
          const label =
            inspected.kind === 'binary'
              ? `binary (contains NUL byte at offset ${inspected.nulOffset})`
              : inspected.label

          if (content.includes('\ufffd')) {
            throw new Error(
              `Refusing to overwrite ${path}: existing file is ${label} (not UTF-8 text) and the new content contains U+FFFD replacement characters, which would corrupt the file. Transcode it with a script instead.`,
            )
          }

          note = `[Encoding note: overwrote existing ${label} file as UTF-8.]`
        }
      }

      const createMode = existing === null && output.startsWith('#!') ? 0o755 : 0o644

      await context.backend.fs.writeFile(location, Buffer.from(output, 'utf-8'), {
        signal,
        createMode,
      })
      abortIf(signal)

      const result: AgentToolResult<unknown> = {
        content: [{ type: 'text', text: `Successfully wrote to ${path}` }],
        details: undefined,
      }

      return note ? appendToolNote(result, note) : result
    },
  }
}

const normalizeToLF = (text: string) => text.replace(/\r\n/g, '\n').replace(/\r/g, '\n')

const getLineEndingAt = (content: string, offset: number) => {
  let lineFeed = content.indexOf('\n', offset)

  if (lineFeed === -1) {
    lineFeed = content.lastIndexOf('\n', offset)
  }

  if (lineFeed === -1) {
    return content.includes('\r') ? '\r' : '\n'
  }

  return content[lineFeed - 1] === '\r' ? '\r\n' : '\n'
}

const applyReplacementsToOriginal = (
  originalContent: string,
  replacements: readonly { matchIndex: number; matchLength: number; newText: string }[],
) => {
  let crlfBefore = 0
  let nextCrlf = originalContent.indexOf('\r\n')
  const toOriginal = (offset: number) => {
    while (nextCrlf !== -1 && nextCrlf - crlfBefore < offset) {
      crlfBefore += 1
      nextCrlf = originalContent.indexOf('\r\n', nextCrlf + 2)
    }

    return offset + crlfBefore
  }
  const parts: string[] = []
  let endsWithCr = false
  const push = (part: string) => {
    if (part.length === 0) {
      return
    }

    if (endsWithCr && part[0] === '\n') {
      parts.push('\n')
    }

    parts.push(part)
    endsWithCr = part[part.length - 1] === '\r'
  }
  let position = 0

  for (const replacement of replacements) {
    const start = toOriginal(replacement.matchIndex)
    push(originalContent.slice(position, start))
    const ending = getLineEndingAt(originalContent, start)
    push(ending === '\n' ? replacement.newText : replacement.newText.replaceAll('\n', ending))
    position = toOriginal(replacement.matchIndex + replacement.matchLength)
  }

  push(originalContent.slice(position))

  return parts.join('')
}

const notFoundError = (path: string, editIndex: number, totalEdits: number) =>
  totalEdits === 1
    ? new Error(
        `Could not find the exact text in ${path}. The old text must match exactly including all whitespace and newlines.`,
      )
    : new Error(
        `Could not find edits[${editIndex}] in ${path}. The oldText must match exactly including all whitespace and newlines.`,
      )

const duplicateError = (path: string, editIndex: number, totalEdits: number, occurrences: number) =>
  totalEdits === 1
    ? new Error(
        `Found ${occurrences} occurrences of the text in ${path}. The text must be unique. Please provide more context to make it unique.`,
      )
    : new Error(
        `Found ${occurrences} occurrences of edits[${editIndex}] in ${path}. Each oldText must be unique. Please provide more context to make it unique.`,
      )

const emptyOldTextError = (path: string, editIndex: number, totalEdits: number) =>
  totalEdits === 1
    ? new Error(`oldText must not be empty in ${path}.`)
    : new Error(`edits[${editIndex}].oldText must not be empty in ${path}.`)

const noChangeError = (path: string, totalEdits: number) =>
  totalEdits === 1
    ? new Error(`No changes made to ${path}. The replacement produced identical content.`)
    : new Error(`No changes made to ${path}. The replacements produced identical content.`)

type NormalizedEdit = { oldText: string; newText: string }

const applyEdits = (normalizedContent: string, edits: readonly NormalizedEdit[], path: string) => {
  const normalizedEdits = edits.map((edit) => ({
    oldText: normalizeToLF(edit.oldText),
    newText: normalizeToLF(edit.newText),
  }))
  const total = normalizedEdits.length

  for (let index = 0; index < total; index += 1) {
    if (normalizedEdits[index]!.oldText.length === 0) {
      throw emptyOldTextError(path, index, total)
    }
  }

  const matches: { editIndex: number; matchIndex: number; matchLength: number; newText: string }[] =
    []

  for (let index = 0; index < total; index += 1) {
    const edit = normalizedEdits[index]!
    const at = normalizedContent.indexOf(edit.oldText)

    if (at === -1) {
      throw notFoundError(path, index, total)
    }

    let occurrences = 0
    let cursor = 0

    for (;;) {
      const found = normalizedContent.indexOf(edit.oldText, cursor)

      if (found === -1) {
        break
      }

      occurrences += 1
      cursor = found + edit.oldText.length
    }

    if (occurrences > 1) {
      throw duplicateError(path, index, total, occurrences)
    }

    matches.push({
      editIndex: index,
      matchIndex: at,
      matchLength: edit.oldText.length,
      newText: edit.newText,
    })
  }

  const sorted = [...matches].sort((left, right) => left.matchIndex - right.matchIndex)

  for (let index = 1; index < sorted.length; index += 1) {
    const previous = sorted[index - 1]!
    const current = sorted[index]!

    if (previous.matchIndex + previous.matchLength > current.matchIndex) {
      throw new Error(
        `edits[${previous.editIndex}] and edits[${current.editIndex}] overlap in ${path}. Merge them into one edit or target disjoint regions.`,
      )
    }
  }

  let newContent = normalizedContent

  for (const match of [...sorted].reverse()) {
    newContent =
      newContent.slice(0, match.matchIndex) +
      match.newText +
      newContent.slice(match.matchIndex + match.matchLength)
  }

  if (newContent === normalizedContent) {
    throw noChangeError(path, total)
  }

  return { newContent, replacements: sorted }
}

const withRepairedEdit = (
  params: EditParams,
  index: number,
  repair: { oldText: string; newText: string },
) => ({
  ...params,
  edits: editsOf(params).map((entry, at) =>
    at === index ? { oldText: repair.oldText, newText: repair.newText } : entry,
  ),
})

export const createRemoteEditTool = (context: RemoteToolContext): AgentTool<any> => {
  const base = createEditTool(context.cwd)

  return {
    ...base,
    description: `${base.description} Edits are all-or-nothing: if any edit fails, the file is unchanged. UTF-8 text only; matches with LF and preserves existing CRLF line endings and UTF-8 BOM. Give the smallest unique oldText that covers the change; a leading-indentation difference still matches and newText is shifted to the file's indentation.`,
    execute: async (_toolCallId, rawParams, signal): Promise<AgentToolResult<unknown>> => {
      const prepared = normalizeEditArgs(rawParams) as EditParams
      let current = prepared
      const repairedLines: number[] = []
      const attempted = new Set<number>()
      let lastContent: string | null = null

      for (;;) {
        try {
          abortIf(signal)
          const { path } = current

          if (typeof path !== 'string' || !path) {
            throw new Error('Edit tool input is invalid: path is required.')
          }

          const edits = editsOf(current)

          if (edits.length === 0) {
            throw new Error(
              'Edit tool input is invalid. edits must contain at least one replacement.',
            )
          }

          const { edits: rawEdits } = current

          if (!Array.isArray(rawEdits) || rawEdits.length === 0) {
            throw new Error(
              'Edit tool input is invalid. edits must contain at least one replacement.',
            )
          }

          const location = locationOf(context.connectionId, path)
          let buffer: Buffer

          try {
            buffer = await context.backend.fs.readFile(location, { signal, maxBytes: readMaxBytes })
          } catch (error) {
            if (error instanceof RemoteError && error.code === 'aborted') {
              throw new Error('Operation aborted')
            }

            const errorCode = error instanceof RemoteError ? error.code : 'io'
            const code =
              errorCode === 'not_found'
                ? 'ENOENT'
                : errorCode === 'permission'
                  ? 'EACCES'
                  : errorCode

            throw new Error(`Could not edit file: ${path}. Error code: ${code}.`)
          }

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

          const raw = buffer.toString('utf-8')
          const bom = raw.startsWith('\ufeff') ? '\ufeff' : ''
          const content = bom ? raw.slice(1) : raw

          lastContent = content

          const normalized = normalizeToLF(content)
          const result = applyEdits(normalized, edits, path)
          const finalContent =
            content === normalized
              ? `${bom}${result.newContent}`
              : `${bom}${applyReplacementsToOriginal(content, result.replacements)}`

          abortIf(signal)
          await context.backend.fs.writeFile(location, Buffer.from(finalContent, 'utf-8'), {
            signal,
            preserveMode: true,
          })
          abortIf(signal)

          const notes = [
            content ? fuzzyMatchNote(content, current) : null,
            repairedLines.length > 0
              ? `[Note: matched ${repairedLines.length === 1 ? `line ${repairedLines[0]}` : `lines ${repairedLines.join(', ')}`} after ignoring leading indentation; newText was re-indented to the file.]`
              : null,
          ].filter((note): note is string => note !== null)
          const resultContent: AgentToolResult<unknown> = {
            content: [
              { type: 'text', text: `Successfully replaced ${edits.length} block(s) in ${path}.` },
            ],
            details: undefined,
          }

          return notes.reduce((output, note) => appendToolNote(output, note), resultContent)
        } catch (error) {
          const index = error instanceof Error ? notFoundEditIndex(error.message) : null
          const edit = index === null ? undefined : editsOf(current)[index]

          if (lastContent && index !== null && edit && !attempted.has(index)) {
            attempted.add(index)
            const repair = repairIndentation(lastContent, edit.oldText, edit.newText)

            if (repair) {
              repairedLines.push(repair.line)
              current = withRepairedEdit(current, index, repair)
              continue
            }
          }

          if (error instanceof Error) {
            const rewritten = rewriteEditError(error.message, current, lastContent)

            if (rewritten !== error.message) {
              throw new Error(rewritten)
            }
          }

          throw error
        }
      }
    },
  }
}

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

      if (!(await context.backend.fs.exists(location))) {
        throw new Error(`Path not found: ${dirPath}`)
      }

      const info = await context.backend.fs.stat(location)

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
