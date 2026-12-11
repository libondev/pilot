import {
  applyEdits,
  modify,
  parse,
  printParseErrorCode,
  type JSONPath,
  type ParseError,
} from 'jsonc-parser'
import { createHash, randomUUID } from 'node:crypto'
import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { AppError } from '../core/app-error.js'
import { dominantLineEnding, stripBom } from '../core/text-format.js'
import { isWindows } from '../platform.js'

/** A single edit. `undefined` as the value removes the path instead of setting it. */
export type JsonChange = [path: JSONPath, value: unknown]

// A directory of its own instead of userData, which the installer wipes on uninstall and update. Also
// derivable without Electron, which is how the CLI agrees on the same path.
const pilotHome = (home: string) => path.join(home, '.config', 'pilot')

let dataDirOverride: string | undefined

/** The app data directory every module writes into (settings.json, providers.json, secrets.json, sessions.db). */
export const dataDir = () => dataDirOverride ?? pilotHome(homedir())

/** Test-only: point every module at a throwaway directory. `undefined` restores the real one. */
export const setDataDirForTest = (dir: string | undefined) => {
  dataDirOverride = dir
}

export const dataPath = (name: string) => path.join(dataDir(), name)

const readText = (file: string) => {
  try {
    return stripBom(readFileSync(file, 'utf8'))
  } catch (error) {
    // No file yet is the normal first-run state, anything else is worth reporting
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return undefined
    }

    throw new AppError(
      'file.unreadable',
      { file, code: (error as NodeJS.ErrnoException).code ?? 'unknown' },
      { cause: error },
    )
  }
}

// Comments and trailing commas are already tolerated, so anything left here is a real syntax error
const parseChecked = <T>(file: string, text: string): T => {
  const errors: ParseError[] = []
  const value = parse(text, errors, { allowTrailingComma: true }) as T

  if (errors.length === 0) {
    return value
  }

  const { error, offset } = errors[0]
  const before = text.slice(0, offset)

  throw new AppError('file.invalidJson', {
    file,
    line: before.split('\n').length,
    column: offset - before.lastIndexOf('\n'),
    reason: printParseErrorCode(error),
  })
}

export const readJson = <T>(file: string): T | undefined => {
  const text = readText(file)

  return text === undefined ? undefined : parseChecked<T>(file, text)
}

// `mode` is for files whose contents are secret: a stale temp file may already exist with wider
// permissions, so set them before the rename instead of relying on creation defaults.
export const writeTextAtomically = (file: string, text: string, mode?: number) => {
  // Unique per writer: the app and the CLI can write the same file at the same time, and a shared
  // `<file>.tmp` would let either of them truncate the other's pending content.
  const pending = `${file}.${process.pid}.${randomUUID()}.tmp`
  mkdirSync(path.dirname(file), { recursive: true })

  try {
    writeFileSync(pending, text, mode === undefined ? undefined : { mode })
  } catch (error) {
    rmSync(pending, { force: true })
    throw error
  }

  // Windows has no POSIX modes; there the user profile's ACL is what protects the file. Everywhere
  // else a permission that cannot be applied fails closed, because the secret must not stay readable.
  if (mode !== undefined && !isWindows) {
    try {
      chmodSync(pending, mode)
    } catch (error) {
      rmSync(pending, { force: true })

      throw new AppError(
        'file.permissionsFailed',
        { file, code: (error as NodeJS.ErrnoException).code ?? 'unknown' },
        { cause: error },
      )
    }
  }

  try {
    renameSync(pending, file)
  } catch (error) {
    rmSync(pending, { force: true })

    throw new AppError(
      'file.replaceFailed',
      { file, code: (error as NodeJS.ErrnoException).code ?? 'unknown' },
      { cause: error },
    )
  }
}

// Edits the text instead of re-serializing it, which is what keeps comments and formatting intact.
// The signature is a content hash, not mtime+size: two writers can land equal-sized writes inside
// one mtime tick (Windows granularity is ~2s), and the hash is what actually changed.
const contentHash = (text: string) => createHash('sha256').update(text).digest('hex')

// The CLI patches the same files from its own process, so a patch computed from text that changed
// meanwhile would silently drop the other writer's edit. Recompute a few times before conceding.
const PATCH_ATTEMPTS = 3

export const patchJsonFile = (file: string, changes: JsonChange[]) => {
  for (let attempt = 1; attempt <= PATCH_ATTEMPTS; attempt += 1) {
    const text = readText(file) ?? '{}\n'
    const start = contentHash(text)

    // Refuse to rewrite a file that does not parse, rather than edit it mid-fix
    parseChecked(file, text)

    let next = text

    for (const [jsonPath, value] of changes) {
      // Edits carry offsets into the text they were computed from, so each one edits the previous result
      next = applyEdits(
        next,
        modify(next, jsonPath, value, {
          formattingOptions: { tabSize: 2, insertSpaces: true, eol: dominantLineEnding(next) },
        }),
      )
    }

    // Re-read before writing: a mismatch means another process wrote meanwhile, so this attempt's
    // offsets are stale and it must recompute from the new text instead of overwriting it.
    const current = readText(file) ?? '{}\n'

    if (contentHash(current) !== start) {
      if (attempt === PATCH_ATTEMPTS) {
        throw new AppError('file.contended', { file })
      }

      continue
    }

    writeTextAtomically(file, next)
    return
  }
}
