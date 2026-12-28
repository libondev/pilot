import type {
  CommonHookHandler,
  HookEvent,
  HookInput,
  HookInputLike,
  HookMatcherGroup,
  HookNotice,
  HookOutcome,
  HookResult,
} from '../../../shared/hooks/types.js'
import type { ConnectionId } from '../../../shared/workspace/connections.js'
import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { isRecord, messageOf, stringOf } from '../../../shared/core/guards.js'
import { compileMatcher, ifMatches, matcherMatches } from '../../../shared/hooks/config.js'
import { mergeResults } from '../../../shared/hooks/protocol.js'
import { hookPermissionMode } from '../../../shared/hooks/types.js'
import { isApprovalMode } from '../../../shared/settings/approval-mode.js'
import { settingsKeys } from '../../../shared/settings/settings-keys.js'
import { isLocalConnectionId, localConnectionId } from '../../../shared/workspace/connections.js'
import { logError, logWarn } from '../log.js'
import { currentSettings } from '../settings-store.js'
import { hookEnvFileFor, readHookEnv } from './env-file.js'
import { capHookOutput } from './output.js'
import { hookRunRecordOf } from './record.js'
import { recordHook } from './records.js'
import { queueHookReminder } from './reminders.js'
import { runHookHandler } from './runner.js'
import { consumeOnceHandler, sessionGroupsFor } from './session-hooks.js'
import { groupsFor, rememberRoots, untrustedWithHooks } from './store.js'

export type DispatchContext = {
  signal: AbortSignal
  sessionId: string
  cwd: string
  roots: readonly string[]
  /** Absent means local; remote project/local hooks are read and run through this connection. */
  rootConnectionId?: ConnectionId
  /** The session's thinking level, exposed to hooks as `effort` and `$PILOT_EFFORT`. */
  effort?: string
  onNotice?: (notice: HookNotice) => void
  onStop?: (reason: string, event: HookEvent) => void
}

/** Events where `continue:false` has a run-level meaning; observational events discard it. */
const continueScopedEvents = new Set<HookEvent>([
  'UserPromptSubmit',
  'PreToolUse',
  'PermissionRequest',
  'PostToolUse',
  'PostToolUseFailure',
  'PostToolBatch',
  'PreCompact',
  'Stop',
  'SubagentStop',
])

type Job = {
  index: number
  group: HookMatcherGroup
  handler: CommonHookHandler
  background: boolean
  connectionId: ConnectionId
}

/** The input field an event's matcher compares against when the call names no tool. */
const matcherFieldOf: Partial<Record<HookEvent, string>> = {
  SessionStart: 'source',
  ConfigChange: 'source',
  PreCompact: 'trigger',
  PostCompact: 'trigger',
  SessionEnd: 'reason',
  Notification: 'notification_type',
  SubagentStart: 'agent_type',
  SubagentStop: 'agent_type',
  DirectoryAdded: 'path',
}

const matcherValues = (event: HookEvent, input: HookInputLike): string[] => {
  if (event === 'SubagentStart' || event === 'SubagentStop') {
    return [stringOf(input.agent_type), stringOf(input.pilot_agent_name)].filter(
      (value): value is string => value !== undefined && value.length > 0,
    )
  }

  const values = [
    stringOf(input.tool_name),
    stringOf(input.tool_name_raw),
    stringOf(input.pilot_tool_name),
  ].filter((value): value is string => value !== undefined)

  if (values.length) {
    return values
  }

  const field = matcherFieldOf[event]

  const value = field ? stringOf(input[field]) : undefined
  return value ? [value] : []
}

const record = (result: HookResult, event: HookEvent) => recordHook(hookRunRecordOf(result, event))

/**
 * The env file is only resolved when a handler reads it: `JSON.stringify` and object spread both
 * trigger the getter, every other path pays nothing.
 */
const lazyField = (target: object, key: string, resolve: () => string) => {
  let value: string | undefined

  Object.defineProperty(target, key, {
    enumerable: true,
    configurable: true,
    get: () => (value ??= resolve()),
  })
}

/** Matcher and `if` run against the call site's own input, before any payload is built. */
const collectJobs = (
  event: HookEvent,
  groups: readonly HookMatcherGroup[],
  input: HookInputLike,
  ctx: DispatchContext,
  workspaceConnectionId: ConnectionId,
): Job[] => {
  const jobs: Job[] = []
  const toolName = stringOf(input.tool_name_raw) ?? stringOf(input.tool_name) ?? ''
  const args = isRecord(input.tool_input) ? input.tool_input : {}

  for (const group of groups) {
    if (!matcherMatches(compileMatcher(group.matcher), ...matcherValues(event, input))) {
      continue
    }

    for (const handler of group.hooks) {
      if (!ifMatches(handler.if, toolName, args)) {
        continue
      }

      if (handler.statusMessage) {
        ctx.onNotice?.({ kind: 'status', message: handler.statusMessage })
      }

      jobs.push({
        index: jobs.length,
        group,
        handler,
        background: handler.async === true || handler.asyncRewake === true,
        connectionId:
          group.source === 'project' || group.source === 'local'
            ? workspaceConnectionId
            : (group.connectionId ?? localConnectionId),
      })
    }
  }

  return jobs
}

/** The single entry point every lifecycle call site uses. */
export const dispatch = async (
  event: HookEvent,
  input: HookInputLike,
  ctx: DispatchContext,
): Promise<HookOutcome> => {
  const connectionId = ctx.rootConnectionId ?? localConnectionId

  if (isLocalConnectionId(connectionId)) {
    // Remembered for the settings UI even when nothing matches: this is a string operation, no I/O
    rememberRoots(ctx.roots)
  }

  // Cheap tests first: switched off reads no hook file, and no matching handler reads no payload
  if (!currentSettings()[settingsKeys.hooks.enabled]) {
    return mergeResults([])
  }

  for (const root of await untrustedWithHooks(ctx.roots, connectionId)) {
    logWarn('hooks', `project hooks in ${root} are ignored until the workspace is trusted`)
  }

  const groups = [
    ...(await groupsFor(event, ctx.roots, connectionId)),
    ...sessionGroupsFor(event, ctx.sessionId),
  ]

  if (!groups.length) {
    return mergeResults([])
  }

  const jobs = collectJobs(event, groups, input, ctx, connectionId)

  // Configured but nothing matches this call: no payload and no environment read
  if (!jobs.length) {
    return mergeResults([])
  }

  const approval = currentSettings()[settingsKeys.tools.approvalMode]

  const basePayload: HookInput = {
    ...input,
    hook_event_name: event,
    session_id: ctx.sessionId,
    cwd: ctx.cwd,
    ...(ctx.effort ? { effort: { level: ctx.effort } } : {}),
    permission_mode: hookPermissionMode(isApprovalMode(approval) ? approval : undefined),
  }
  const remoteWorkspace = !isLocalConnectionId(connectionId)
  const hookEnv = ctx.sessionId ? readHookEnv(ctx.sessionId) : undefined

  const runJob = async (job: Job): Promise<HookResult> => {
    try {
      const payload: HookInput = { ...basePayload }
      const localExecution = isLocalConnectionId(job.connectionId)

      if (ctx.sessionId && localExecution) {
        lazyField(payload, 'PILOT_HOOK_ENV_FILE', () => hookEnvFileFor(ctx.sessionId))
      }

      const captured = await runHookHandler(payload, job.handler, job.group.source, {
        signal: ctx.signal,
        sessionId: ctx.sessionId,
        cwd: ctx.cwd,
        env: hookEnv,
        background: job.background,
        connectionId: job.connectionId,
        ...(localExecution && remoteWorkspace ? { spawnCwd: homedir() } : {}),
      })
      const result = capHookOutput(captured, ctx.sessionId)

      record(result, event)

      if (result.status === 'ok') {
        consumeOnceHandler(job.handler, ctx.sessionId)
      }

      return result
    } catch (error) {
      logError('hooks', `hook job failed for ${event}`, error)

      return {
        id: randomUUID(),
        source: job.group.source,
        handler: job.handler,
        status: job.handler.onFailure === 'block' ? 'blocked' : 'error',
        durationMs: 0,
        error: messageOf(error),
      }
    }
  }

  for (const job of jobs.filter((entry) => entry.background)) {
    void runJob(job)
      .then((result) => {
        if (job.handler.asyncRewake && result.status === 'blocked') {
          const message = result.stderr || result.stdout || 'A background hook requested attention'

          queueHookReminder(ctx.sessionId, message)
          ctx.onNotice?.({
            kind: 'system',
            message,
            translation: { key: 'chat.hookNotice.background', params: { reason: message } },
          })
        }
      })
      .catch((error) => {
        logError('hooks', `background hook failed for ${event}`, error)
      })
  }

  const foreground = jobs.filter((entry) => !entry.background)
  const outcomes: { index: number; result: HookResult }[] = []
  let cursor = 0

  await Promise.all(
    Array.from({ length: Math.min(12, foreground.length) }, async () => {
      while (cursor < foreground.length) {
        const job = foreground[cursor++]!
        outcomes.push({ index: job.index, result: await runJob(job) })
      }
    }),
  )
  outcomes.sort((a, b) => a.index - b.index)

  const outcome = mergeResults(outcomes.map((entry) => entry.result))

  if (outcome.stop && continueScopedEvents.has(event)) {
    ctx.onStop?.(outcome.stopReason ?? outcome.blockReason ?? 'Hooks requested stopping', event)
  }

  for (const notice of outcome.notices) {
    ctx.onNotice?.(notice)
  }

  return outcome
}
