import { appendFileSync, mkdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { dataDir } from '../storage/json-file.js'

/** Append-only request log: the CLI appends, the running app watches the file count. */
export const setupRequestFile = () => path.join(dataDir(), 'setup-requests.jsonl')

export const readSetupRequest = (): number => {
  try {
    return readFileSync(setupRequestFile(), 'utf8')
      .split(/\r?\n/)
      .filter((line) => line.trim().length > 0).length
  } catch {
    return 0
  }
}

export const requestSetup = (): number => {
  const file = setupRequestFile()
  mkdirSync(path.dirname(file), { recursive: true })
  appendFileSync(file, `${Date.now()}\n`, { mode: 0o600 })
  return readSetupRequest()
}
