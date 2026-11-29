import type { HookEvent, HookResult, HookRunRecord } from '../../../shared/hooks/types.js'
import { capOutput } from '../../../shared/hooks/protocol.js'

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
