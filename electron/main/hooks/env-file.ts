import { mkdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { dataPath } from '../../../shared/storage/json-file.js'

const cache = new Map<
  string,
  { mtimeMs: number; size: number; ino: number; vars: Record<string, string> }
>()
const namePattern = /^[A-Za-z_][A-Za-z0-9_]*$/

export const hookEnvFileFor = (sessionId: string): string => {
  const dir = dataPath('hook-env')
  mkdirSync(dir, { recursive: true })
  return path.join(dir, `${sessionId}.env`)
}

/** Reads the safe `export NAME=value` subset; no shell code is evaluated. */
export const readHookEnv = (sessionId: string): Record<string, string> => {
  const file = hookEnvFileFor(sessionId)

  try {
    const stats = statSync(file)
    const cached = cache.get(file)

    if (
      cached &&
      cached.mtimeMs === stats.mtimeMs &&
      cached.size === stats.size &&
      cached.ino === stats.ino
    ) {
      return cached.vars
    }

    const vars: Record<string, string> = {}

    for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
      const match = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(line.trim())

      if (!match || !namePattern.test(match[1]!)) {
        continue
      }

      const value = match[2]!.trim().replace(/^(['"])(.*)\1$/, '$2')
      vars[match[1]!] = value
    }

    cache.set(file, { mtimeMs: stats.mtimeMs, size: stats.size, ino: stats.ino, vars })
    return vars
  } catch {
    cache.delete(file)
    return {}
  }
}
