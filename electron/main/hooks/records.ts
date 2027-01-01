import type { HookEvent, HookResult, HookRunRecord } from '../../../shared/hooks/types.js'
import { redactSecrets } from '../../../shared/core/redact.js'
import { capOutput } from '../../../shared/hooks/protocol.js'
import { ipcChannels } from '../../../shared/ipc/channels.js'
import { broadcastToWindows } from '../broadcast.js'
import { logError, logInfo, logWarn } from '../log.js'

const maxRecords = 100
const records: HookRunRecord[] = []
/** One window per burst: a tool batch can produce ten records in as many milliseconds. */
const batchMs = 120
let pending: HookRunRecord[] = []
let flushTimer: ReturnType<typeof setTimeout> | undefined

const flushRecords = () => {
  flushTimer = undefined

  if (!pending.length) {
    return
  }

  const batch = pending
  pending = []
  broadcastToWindows(ipcChannels.hooks.records, batch)
}

const clean = (text: string | undefined) => (text ? redactSecrets(text) : undefined)

/** One projection for execution records, shared by dispatch and saved-hook tests. */
export const hookRunRecordOf = (result: HookResult, event: HookEvent): HookRunRecord => {
  const stdout = capOutput(result.stdout ?? '')
  const stderr = capOutput(result.stderr ?? '')

  return {
    id: result.id,
    at: Date.now(),
    event,
    source: result.source,
    handler: result.handler,
    status: result.status,
    durationMs: result.durationMs,
    ...(result.exitCode !== undefined ? { exitCode: result.exitCode } : {}),
    stdout: stdout.text,
    stderr: stderr.text,
    decision: result.output?.decision ?? result.output?.hookSpecificOutput?.permissionDecision,
    reason: result.output?.reason ?? result.output?.hookSpecificOutput?.permissionDecisionReason,
    ...(result.error ? { error: result.error } : {}),
  }
}

export const recordHook = (record: HookRunRecord) => {
  const stored: HookRunRecord = {
    ...record,
    stdout: clean(record.stdout),
    stderr: clean(record.stderr),
    error: clean(record.error),
  }

  records.unshift(stored)

  if (records.length > maxRecords) {
    records.length = maxRecords
  }

  const detail = {
    event: stored.event,
    source: stored.source,
    handler: stored.handler.type,
    status: stored.status,
    durationMs: stored.durationMs,
    exitCode: stored.exitCode,
    ...(stored.decision ? { decision: stored.decision } : {}),
    ...(stored.stdout ? { stdout: stored.stdout } : {}),
    ...(stored.stderr ? { stderr: stored.stderr } : {}),
    ...(stored.error ? { error: stored.error } : {}),
  }

  if (stored.status === 'blocked') {
    logWarn('hooks', 'hook blocked an action', detail)
  } else if (stored.status === 'error' || stored.status === 'timeout') {
    logError('hooks', 'hook failed', detail)
  } else {
    logInfo('hooks', 'hook finished', detail)
  }

  pending.push(stored)

  if (!flushTimer) {
    flushTimer = setTimeout(flushRecords, batchMs)
  }
}

export const hookRecords = (): HookRunRecord[] => [...records]

export const clearHookRecords = () => {
  records.length = 0
  pending = []

  if (flushTimer) {
    clearTimeout(flushTimer)
    flushTimer = undefined
  }
}
