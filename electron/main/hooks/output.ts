import type { HookResult } from '../../../shared/hooks/types.js'
import { readdirSync, statSync, unlinkSync } from 'node:fs'
import path from 'node:path'
import { outputLimit, outputPreview } from '../../../shared/hooks/protocol.js'
import { dataPath, writeTextAtomically } from '../../../shared/storage/json-file.js'

/** A session that spools many over-long outputs keeps the newest ones, not all of them. */
const keepPerSession = 20
const spoolName = /^[A-Za-z0-9_.-]+-[A-Za-z0-9_.-]+\.txt$/

const pruneSpool = (dir: string) => {
  try {
    const entries = readdirSync(dir)
      .filter((name) => spoolName.test(name))
      .map((name) => {
        const file = path.join(dir, name)
        return { file, at: statSync(file).mtimeMs }
      })
      .sort((left, right) => right.at - left.at)

    for (const entry of entries.slice(keepPerSession)) {
      unlinkSync(entry.file)
    }
  } catch {
    // A directory that cannot be pruned still serves its purpose
  }
}

const safeName = (value: string) => value.replace(/[^A-Za-z0-9_.-]/g, '_')

const capField = (
  obj: Record<string, unknown>,
  key: string,
  value: unknown,
  sessionId: string,
  resultId: string,
) => {
  if (typeof value !== 'string' || value.length <= outputLimit) {
    return
  }

  const dir = path.join(dataPath('hook-output'), safeName(sessionId || 'unknown'))
  const file = path.join(dir, `${safeName(resultId)}-${safeName(key)}.txt`)

  try {
    writeTextAtomically(file, value, 0o600)
    pruneSpool(dir)
    obj[key] = `${value.slice(0, outputPreview)}\n\n[full output saved to ${file}]`
  } catch {
    // A context that cannot be spooled is still usable in preview form
    obj[key] = `${value.slice(0, outputPreview)}\n\n[output truncated]`
  }
}

/** Applies the per-field output cap before decisions are merged or recorded. */
export const capHookOutput = (result: HookResult, sessionId: string): HookResult => {
  const output = result.output

  if (!output) {
    return result
  }

  const next: typeof output = { ...output }
  const specific = next.hookSpecificOutput ? { ...next.hookSpecificOutput } : undefined

  for (const key of ['reason', 'stopReason', 'systemMessage']) {
    capField(next, key, next[key as keyof typeof output], sessionId, result.id)
  }

  if (specific) {
    for (const key of ['additionalContext', 'displayContent', 'permissionDecisionReason']) {
      capField(specific, key, specific[key], sessionId, result.id)
    }
    next.hookSpecificOutput = specific
  }

  return { ...result, output: next }
}
