import type { ChatEvent } from '../../../shared/chat/chat.js'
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
import { isRecord } from '../../../shared/core/guards.js'
import { compileMatcher, ifMatches, matcherMatches } from '../../../shared/hooks/config.js'
import { mergeResults } from '../../../shared/hooks/protocol.js'
import { hookPermissionMode } from '../../../shared/hooks/types.js'
import { isApprovalMode } from '../../../shared/settings/approval-mode.js'
import { settingsKeys } from '../../../shared/settings/settings-keys.js'
import { currentSettings } from '../settings-store.js'
import { hookEnvFileFor, readHookEnv } from './env-file.js'
import { capHookOutput } from './output.js'
import { hookRunRecordOf } from './record.js'
import { recordHook } from './records.js'
import { queueHookReminder } from './reminders.js'
import { runHookHandler } from './runner.js'
import { consumeOnceHandler, sessionGroupsFor } from './session-hooks.js'
import { groupsFor, rememberRoots, untrustedWithHooks, warnOnce } from './store.js'
import { transcriptPathFor } from './transcript.js'

export type DispatchContext = {
  signal: AbortSignal
  sessionId: string
  runId: string
  cwd: string
  roots: readonly string[]
  /** The session's thinking level, exposed to hooks as `effort` and `$PILOT_EFFORT`. */
  effort?: string
  transcriptPath?: string
  emit?: (event: ChatEvent) => void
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

const textOf = (value: unknown) => (typeof value === 'string' ? value : undefined)

type Job = {
  index: number
  group: HookMatcherGroup
  handler: CommonHookHandler
  background: boolean
}

const matcherValues = (event: HookEvent, input: HookInputLike): string[] => {
  const values = [
    textOf(input.tool_name),
    textOf(input.tool_name_raw),
    textOf(input.pilot_tool_name),
  ].filter((value): value is string => value !== undefined)

  if (values.length) {
    return values
  }

  // The watch hands both the absolute path and the base name, so an exact name or a path regex matches
  if (event === 'FileChanged') {
    return [textOf(input.file_path), textOf(input.matcher)].filter(
      (value): value is string => value !== undefined,
    )
  }

  const field =
    event === 'SessionStart' || event === 'ConfigChange'
      ? 'source'
      : event === 'PreCompact' || event === 'PostCompact'
        ? 'trigger'
        : event === 'SessionEnd'
          ? 'reason'
          : event === 'Notification'
            ? 'notification_type'
            : event === 'SubagentStart' || event === 'SubagentStop'
              ? 'agent_type'
              : event === 'DirectoryAdded'
                ? 'path'
                : undefined

  const value = field ? textOf(input[field]) : undefined
  return value ? [value] : []
}

const record = (result: HookResult, event: HookEvent) => recordHook(hookRunRecordOf(result, event))

/**
 * A transcript is a file rewrite, so it is only materialised when a handler reads it: `JSON.stringify`
 * and object spread both trigger the getter, every other path pays nothing.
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
): Job[] => {
  const jobs: Job[] = []
  const toolName = textOf(input.tool_name_raw) ?? textOf(input.tool_name) ?? ''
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
  // Remembered for the settings UI even when nothing matches: this is a string operation, no I/O
  rememberRoots(ctx.roots)

  // Told before the match, because a project hook that never runs is what this explains. Cached per
  // root set, so a workspace's files are stat-ed once per process.
  for (const root of untrustedWithHooks(ctx.roots)) {
    warnOnce(`project hooks in ${root} are ignored until the workspace is trusted`)
  }

  // The cheapest test comes first: with no configured handler the settings file is not even read
  const groups = [...groupsFor(event, ctx.roots), ...sessionGroupsFor(event, ctx.sessionId)]

  if (!groups.length) {
    return mergeResults([])
  }

  if (currentSettings()[settingsKeys.hooks.disableAll] === true) {
    return mergeResults([])
  }

  const jobs = collectJobs(event, groups, input, ctx)

  // Configured but nothing matches this call: no payload, no transcript export, no environment read
  if (!jobs.length) {
    return mergeResults([])
  }

  const approval = currentSettings()[settingsKeys.tools.approvalMode]

  const payload: HookInput = {
    ...input,
    hook_event_name: event,
    session_id: ctx.sessionId,
    cwd: ctx.cwd,
    ...(ctx.effort ? { effort: { level: ctx.effort } } : {}),
    permission_mode: hookPermissionMode(isApprovalMode(approval) ? approval : undefined),
  }

  if (ctx.transcriptPath || ctx.sessionId) {
    lazyField(
      payload,
      'transcript_path',
      () => ctx.transcriptPath ?? transcriptPathFor(ctx.sessionId),
    )
  }

  if (ctx.sessionId) {
    lazyField(payload, 'PILOT_HOOK_ENV_FILE', () => hookEnvFileFor(ctx.sessionId))
  }

  const hookEnv = ctx.sessionId ? readHookEnv(ctx.sessionId) : undefined

  const runJob = async (job: Job): Promise<HookResult> => {
    const captured = await runHookHandler(payload, job.handler, job.group.source, {
      signal: ctx.signal,
      cwd: ctx.cwd,
      env: hookEnv,
      background: job.background,
    })
    const result = capHookOutput(captured, ctx.sessionId)

    record(result, event)

    if (result.status === 'ok') {
      consumeOnceHandler(job.handler, ctx.sessionId)
    }

    return result
  }

  for (const job of jobs.filter((entry) => entry.background)) {
    void runJob(job).then((result) => {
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
