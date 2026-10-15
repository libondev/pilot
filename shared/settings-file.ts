import {
  applyEdits,
  modify,
  parse,
  printParseErrorCode,
  type JSONPath,
  type ParseError,
} from 'jsonc-parser'
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'
import process from 'node:process'

/** What a reader sees: the last value that could be read, plus why the file is unreadable now. */
export type FileState<T> = { value: T; error: string | null }

/** A single edit. `undefined` as the value removes the path instead of setting it. */
export type JsonChange = [path: JSONPath, value: unknown]

// A directory of its own instead of userData, which the installer wipes on uninstall and on the way
// through an update. Also derivable without Electron, which is how the CLI agrees on the same path.
export const settingsDir = () => process.env.PILOT_HOME ?? path.join(homedir(), '.pilot')

export const settingsPath = (name: string) => path.join(settingsDir(), name)

// A BOM is what a Windows editor adds on save, so it is noise rather than corruption
const stripBom = (raw: string) => (raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw)

const readText = (file: string) => {
  try {
    return stripBom(readFileSync(file, 'utf8'))
  } catch (error) {
    // No file yet is the normal first-run state, anything else is worth reporting
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return undefined
    }

    throw error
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

  throw new SyntaxError(
    [
      `${file} is not valid JSON: ${printParseErrorCode(error)} at line ${before.split('\n').length} column ${offset - before.lastIndexOf('\n')}.`,
      'Fix that position and try again. Comments and trailing commas are already accepted, so only',
      'a real syntax error lands here.',
    ].join('\n'),
  )
}

export const readJson = <T>(file: string): T | undefined => {
  const text = readText(file)

  return text === undefined ? undefined : parseChecked<T>(file, text)
}

// Match the line endings already in the file, otherwise one edit produces a mixed-EOL document
const eolOf = (text: string) => (text.includes('\r\n') ? '\r\n' : '\n')

const writeFileAtomically = (file: string, text: string) => {
  const pending = `${file}.tmp`
  // The CLI may be the first writer and never runs the startup code that creates this directory
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(pending, text)

  try {
    renameSync(pending, file)
  } catch (error) {
    rmSync(pending, { force: true })

    throw new Error(
      `${file} could not be replaced (${(error as NodeJS.ErrnoException).code}). Another program may have it open.`,
      { cause: error },
    )
  }
}

// Edits the text instead of re-serializing it, which is what keeps comments and formatting intact
export const patchJsonFile = (file: string, changes: JsonChange[]) => {
  const text = readText(file) ?? '{}\n'

  // Refuse to rewrite a file that does not parse, rather than edit it mid-fix
  parseChecked(file, text)

  let next = text

  for (const [path, value] of changes) {
    // Edits carry offsets into the text they were computed from, so each one edits the previous result
    next = applyEdits(
      next,
      modify(next, path, value, {
        formattingOptions: { tabSize: 2, insertSpaces: true, eol: eolOf(next) },
      }),
    )
  }

  writeFileAtomically(file, next)
}
