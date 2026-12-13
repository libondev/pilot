import type { AgentTool, AgentToolResult } from '@earendil-works/pi-agent-core'
import {
  createEditTool,
  createReadTool,
  createWriteTool,
  detectSupportedImageMimeTypeFromFile,
} from '@earendil-works/pi-coding-agent'
import { AsyncLocalStorage } from 'node:async_hooks'
import { constants } from 'node:fs'
import {
  access as fsAccess,
  mkdir as fsMkdir,
  open as fsOpen,
  readFile as fsReadFile,
  writeFile as fsWriteFile,
} from 'node:fs/promises'
import { isRecord } from '../../../shared/core/guards.js'
import { skillFileOf, type SkillFile } from '../skill-file.js'
import { fuzzyMatchNote, normalizeEditArgs, rewriteEditError } from './edit-diagnostics.js'
import { ByteSample, inspectTextBytes, preserveExistingFormat } from './file-encoding.js'

/**
 * Pilot's safeguards around pi's `read`, `edit` and `write` tools:
 * - binary (NUL-containing) and non-UTF-8 files are surfaced on `read`, rejected on `edit` (no
 *   silent corruption or retry loop), and protected against garbled `\uFFFD` overwrites on `write`;
 * - `write` preserves an existing UTF-8 file's BOM and dominant CRLF/LF line endings;
 * - `edit` normalizes argument quirks (`oldString`/`newString`, stringified or single `edits`),
 *   adds line numbers for duplicates, indentation/closest-match hints for misses, clearer
 *   no-change errors, and a line-numbered notice when fuzzy matching ran.
 */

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

type CallCapture = {
  sample?: ByteSample
  readPath?: string
  readBytes?: number
  head?: Buffer[]
  headBytes?: number
  editContent?: string
  writeNote?: string
}

/** Enough of the file for its frontmatter, so a `SKILL.md` can be named without reading it twice. */
const HEAD_LIMIT = 64 * 1024

const captureHead = (state: CallCapture | undefined, bytes: Buffer) => {
  const room = HEAD_LIMIT - (state?.headBytes ?? HEAD_LIMIT)

  if (!state || room <= 0) {
    return
  }

  state.head ??= []
  state.head.push(bytes.subarray(0, room))
  state.headBytes = (state.headBytes ?? 0) + Math.min(bytes.byteLength, room)
}

/** The skill a read loaded, read off the file it just opened; `null` when the read took another path. */
const readSkillOf = (state?: CallCapture): SkillFile | null => {
  const head = state?.head?.length ? Buffer.concat(state.head).toString('utf-8') : ''

  return state?.readPath && head ? skillFileOf(state.readPath, head) : null
}

const callCapture = new AsyncLocalStorage<CallCapture>()

async function* readLocalFileChunks(path: string, state?: CallCapture): AsyncIterable<Uint8Array> {
  const handle = await fsOpen(path, 'r')

  try {
    const stats = await handle.stat()

    if (state) {
      state.readPath = path
      state.readBytes = stats.size
    }

    const end = stats.isFile() && stats.size > 0 ? stats.size - 1 : undefined

    for await (const chunk of handle.createReadStream({ end, autoClose: false })) {
      const bytes = typeof chunk === 'string' ? Buffer.from(chunk) : chunk
      state?.sample?.push(bytes)
      captureHead(state, bytes)
      yield bytes
    }
  } finally {
    await handle.close()
  }
}

export const createPilotReadTool = (cwd: string): AgentTool<any> => {
  const tool = createReadTool(cwd, {
    operations: {
      access: (path) => fsAccess(path, constants.R_OK),
      readFile: async (path) => {
        const buffer = await fsReadFile(path)
        const state = callCapture.getStore()

        if (state) {
          state.readPath = path
          state.readBytes = buffer.byteLength
          state.sample?.push(buffer)
          captureHead(state, buffer)
        }

        return buffer
      },
      createReadStream: (path) => readLocalFileChunks(path, callCapture.getStore()),
      detectImageMimeType: detectSupportedImageMimeTypeFromFile,
    },
  })

  return {
    ...tool,
    execute: (toolCallId, params, signal, onUpdate) =>
      callCapture.run({ sample: new ByteSample() }, async () => {
        const result = await tool.execute(toolCallId, params, signal, onUpdate)
        const state = callCapture.getStore()
        const skill = readSkillOf(state)

        // The row a read becomes names the skill it loaded, so the renderer never infers one from a path
        const finish = (outcome: AgentToolResult<any>) =>
          skill
            ? {
                ...outcome,
                details: { ...(isRecord(outcome.details) ? outcome.details : {}), skill },
              }
            : outcome

        if (result.content.some((block) => block.type === 'image')) {
          return result
        }

        const inspected = state?.sample?.inspect()

        if (!inspected || inspected.kind === 'utf8') {
          return finish(result)
        }

        if (inspected.kind === 'binary') {
          const target = state?.readPath ?? String(params.path ?? '')
          const size = state?.readBytes !== undefined ? `${state.readBytes} bytes, ` : ''
          const summary = `[Binary file: ${target} (${size}contains NUL byte at offset ${inspected.nulOffset}). Do not use edit on binary files; inspect with a script or hex tool if needed.]`

          return finish({
            content: [{ type: 'text' as const, text: summary }],
            details: undefined,
            structuredContent: summary,
          })
        }

        return finish(
          appendToolNote(
            result,
            `[Encoding warning: file is not valid UTF-8 (detected ${inspected.label}). Characters shown as U+FFFD are decoding errors; do not use edit on this file until it is transcoded to UTF-8.]`,
          ),
        )
      }),
  }
}

export const createPilotEditTool = (cwd: string): AgentTool<any> => {
  const tool = createEditTool(cwd, {
    operations: {
      access: (path) => fsAccess(path, constants.R_OK | constants.W_OK),
      readFile: async (path) => {
        const buffer = await fsReadFile(path)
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

        const state = callCapture.getStore()

        if (state) {
          const text = buffer.toString('utf-8')
          state.editContent = text.startsWith('\ufeff') ? text.slice(1) : text
        }

        return buffer
      },
      writeFile: (path, content) => fsWriteFile(path, content, 'utf-8'),
    },
  })

  return {
    ...tool,
    description: `${tool.description} Edits are all-or-nothing: if any edit fails, the file is unchanged. UTF-8 text only; matches with LF and preserves existing CRLF line endings and UTF-8 BOM.`,
    prepareArguments: normalizeEditArgs as typeof tool.prepareArguments,
    execute: (toolCallId, params, signal, onUpdate) => {
      const prepared = normalizeEditArgs(params) as typeof params

      return callCapture.run({}, async () => {
        try {
          const result = await tool.execute(toolCallId, prepared, signal, onUpdate)
          const before = callCapture.getStore()?.editContent
          const note = before ? fuzzyMatchNote(before, prepared) : null

          return note ? appendToolNote(result, note) : result
        } catch (error) {
          if (error instanceof Error) {
            const rewritten = rewriteEditError(
              error.message,
              prepared,
              callCapture.getStore()?.editContent ?? null,
            )

            if (rewritten !== error.message) {
              throw new Error(rewritten)
            }
          }

          throw error
        }
      })
    },
  }
}

export const createPilotWriteTool = (cwd: string): AgentTool<any> => {
  const tool = createWriteTool(cwd, {
    operations: {
      mkdir: async (dir) => {
        await fsMkdir(dir, { recursive: true })
      },
      writeFile: async (path, content) => {
        let output = content
        let existing: Buffer | null = null

        try {
          existing = await fsReadFile(path)
        } catch {
          // New file or unreadable path (for example EISDIR): fall through to fsWriteFile.
        }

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

            const state = callCapture.getStore()

            if (state) {
              state.writeNote = `[Encoding note: overwrote existing ${label} file as UTF-8.]`
            }
          }
        }

        await fsWriteFile(path, output, 'utf-8')
      },
    },
  })

  return {
    ...tool,
    description: `${tool.description} Writes UTF-8 (LF for new files; preserves BOM and dominant CRLF/LF line endings when overwriting an existing UTF-8 file).`,
    execute: (toolCallId, params, signal, onUpdate) =>
      callCapture.run({}, async () => {
        const result = await tool.execute(toolCallId, params, signal, onUpdate)
        const note = callCapture.getStore()?.writeNote

        return note ? appendToolNote(result, note) : result
      }),
  }
}
