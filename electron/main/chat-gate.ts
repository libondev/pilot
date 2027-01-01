import type { ChatApprovalDecision, ChatImage } from '../../shared/chat/chat.js'
import type { NamedRoot } from '../../shared/chat/workspace-labels.js'
import type { HookInputLike } from '../../shared/hooks/types.js'
import type { ConnectionId, WorkspaceLocation } from '../../shared/workspace/connections.js'
import type { PlannedCall } from './chat-tools.js'
import type { DispatchContext } from './hooks/dispatch.js'
import type { ResolvedPath } from './tools/paths.js'
import type { WorkspaceBackend } from './workspace/types.js'
import type { AgentTool, AgentToolResult } from '@earendil-works/pi-agent-core'
import type { ToolCall } from '@earendil-works/pi-ai'
import { isRecord, messageOf } from '../../shared/core/guards.js'

/**
 * The arguments exactly as the model supplied them: a hook echoing this back as `updatedInput` would
 * otherwise write Pilot's own field into the real call.
 */
const toolInputOf = (args: unknown): Record<string, unknown> => (isRecord(args) ? args : {})

const toolResponseOf = (
  name: string,
  output: string,
  isError: boolean,
  args: unknown,
  images: readonly { mimeType: string }[] = [],
): Record<string, unknown> => {
  const input = isRecord(args) ? args : {}
  const path = input.path

  if (name === 'bash') {
    return {
      stdout: output,
      stderr: '',
      interrupted: false,
      success: !isError,
    }
  }

  if (name === 'write' || name === 'edit') {
    return {
      ...(typeof path === 'string' ? { filePath: path } : {}),
      success: !isError,
    }
  }

  return {
    content: output,
    success: !isError,
    ...(images.length ? { images: images.map((image) => ({ mimeType: image.mimeType })) } : {}),
  }
}
import { cappedToolImages, deniedOutput, toolImagesOf, toolOutputOf } from './chat-tools.js'
import { safeBackendOf } from './checkpoints.js'
import { logWarn } from './log.js'
import { withFileMutationQueue } from './tools/file-mutation-queue.js'
import { resolveExistingPath } from './tools/path-spelling.js'
import { callersOfTool, isCallableBy, toolControlOf } from './tools/types.js'

/**
 * The gate every tool call passes: the batch the model asked for and the calls a script makes. Both are
 * cleared one at a time and run through the same policy, hooks, approval card, `/rewind` snapshot and
 * PostToolUse steps, so a nested call has no path that could skip one. One queue for both, because
 * `pause-registry` allows one pause per conversation.
 */

type ClearOptions = {
  signal: AbortSignal
  /**
   * A call made from inside another tool's script. The approval card belongs to the parent's row,
   * because a nested call has no part of its own, and hooks learn which tool issued it.
   */
  parent?: { id: string; tool: string }
  /** Pre-resolved tool for a side agent whose fixed tool set is independent of the parent's toggles. */
  tool?: AgentTool<any>
  /** Fires around user approval waits so a script deadline does not expire while waiting on the user. */
  onApprovalWait?: (waiting: boolean) => void
}

export type CallGate = {
  clear: (call: ToolCall, options: ClearOptions) => Promise<PlannedCall>
  run: (entry: PlannedCall, options: { signal: AbortSignal }) => Promise<void>
}

export type CallGateDeps = {
  sessionId: string
  roots: readonly NamedRoot[]
  resolvePath: (path: string) => ResolvedPath
  /** A tool that was loaded mid-turn is executable even when it was not declared. */
  lookup: (name: string) => AgentTool<any> | undefined
  isDisabled: (name: string) => boolean
  hookCtx: (signal: AbortSignal) => DispatchContext
  notifyPause: () => void
  // Everything below is I/O or turn state, so a test can replace it with a double.
  dispatch: typeof import('./hooks/dispatch.js').dispatch
  review: typeof import('./chat-approval.js').reviewToolCall
  askApproval: typeof import('./chat-approval.js').askApproval
  savePermissions: typeof import('./chat-approval.js').saveHookPermissions
  /** The caller closes over its turn and path resolver; the gate never sees either. */
  captureBefore: (tool: string, args: unknown) => Promise<void>
  backendOf?: (connectionId: ConnectionId) => WorkspaceBackend | null
  fitImages?: (
    images: readonly ChatImage[],
  ) => Promise<{ images: ChatImage[]; notes: readonly string[] }>
}

const toolHookInput = (
  call: ToolCall,
  extra: Record<string, unknown> = {},
  parent?: { id: string; tool: string },
): HookInputLike => ({
  tool_name: call.name,
  tool_name_raw: call.name,
  pilot_tool_name: call.name,
  tool_input: toolInputOf(call.arguments),
  tool_use_id: call.id,
  ...(parent ? { pilot_parent_tool_use_id: parent.id } : {}),
  ...extra,
})

const abortedTool = Symbol('aborted tool')

/**
 * A tool that ignores its signal must not keep the run busy: the stop still settles the call, and the
 * tool's late settlement is dropped.
 */
const untilAborted = (execute: Promise<AgentToolResult<unknown>>, signal: AbortSignal) =>
  new Promise<AgentToolResult<unknown> | typeof abortedTool>((resolve, reject) => {
    if (signal.aborted) {
      void execute.catch(() => undefined)
      resolve(abortedTool)

      return
    }

    const onAbort = () => resolve(abortedTool)

    signal.addEventListener('abort', onAbort, { once: true })
    execute.then(
      (result) => {
        signal.removeEventListener('abort', onAbort)
        resolve(result)
      },
      (error) => {
        signal.removeEventListener('abort', onAbort)
        reject(error)
      },
    )
  })

export const createCallGate = (deps: CallGateDeps): CallGate => {
  // One queue for the whole run: a clear that is waiting on the user holds the next one back, which
  // is what keeps the session's single pause honest when two calls arrive together.
  let queue: Promise<unknown> = Promise.resolve()

  const clear = (call: ToolCall, options: ClearOptions): Promise<PlannedCall> => {
    const next = queue.then(() => clearOne(call, options))

    // The returned promise keeps its rejection; the queue must not be poisoned by it.
    queue = next.then(
      () => undefined,
      () => undefined,
    )

    return next
  }

  const clearOne = async (call: ToolCall, options: ClearOptions): Promise<PlannedCall> => {
    const { signal, parent } = options

    if (signal.aborted) {
      return {
        call,
        parent,
        output: '[aborted before the tool was started]',
        isError: true,
        refused: true,
      }
    }

    // A frozen conversation keeps a disabled tool declared; refusing it here is what applies it
    const tool = options.tool ?? (deps.isDisabled(call.name) ? undefined : deps.lookup(call.name))

    if (!tool) {
      return {
        call,
        parent,
        output: deps.isDisabled(call.name)
          ? `The user disabled the "${call.name}" tool, so it cannot be used in this conversation.`
          : `Unknown tool: ${call.name}`,
        isError: true,
        refused: true,
      }
    }

    const callers = callersOfTool(tool)

    if (parent === undefined && !isCallableBy(callers, 'model')) {
      return {
        call,
        tool,
        parent,
        output: `Tool "${call.name}" can only be called from codemode scripts.`,
        isError: true,
        refused: true,
      }
    }

    if (parent !== undefined && !isCallableBy(callers, 'tools')) {
      return {
        call,
        tool,
        parent,
        output: `Tool "${call.name}" cannot be called from scripts.`,
        isError: true,
        refused: true,
      }
    }

    try {
      const ctx = deps.hookCtx(signal)
      const refused = (reason?: string, retry?: boolean): PlannedCall => ({
        call,
        tool,
        parent,
        output: [
          reason ? `${deniedOutput(call.name)} Hook reason: ${reason}` : deniedOutput(call.name),
          ...(retry ? ['The hook says this call may be retried.'] : []),
        ].join(' '),
        isError: true,
        refused: true,
      })
      const denied = async (reason?: string): Promise<PlannedCall> => {
        const outcome = await deps.dispatch(
          'PermissionDenied',
          toolHookInput(call, { reason: reason ?? 'permission denied' }, parent),
          ctx,
        )

        return refused(reason, outcome.retry)
      }

      // Read per call, so a mode change or a rule stored by the previous call applies at once
      let review = deps.review({
        tool: call.name,
        args: call.arguments,
        roots: deps.roots,
        resolvePath: deps.resolvePath,
      })

      if (review.action === 'deny') {
        return denied(review.reason)
      }

      const pre = await deps.dispatch(
        'PreToolUse',
        toolHookInput(call, { permission_suggestions: [] }, parent),
        ctx,
      )

      if (pre.permissionDecision === 'deny' || pre.blockReason) {
        return denied(pre.permissionReason ?? pre.blockReason)
      }

      if (pre.updatedInput) {
        Object.assign(call, { arguments: pre.updatedInput })
        review = deps.review({
          tool: call.name,
          args: call.arguments,
          roots: deps.roots,
          resolvePath: deps.resolvePath,
        })

        if (review.action === 'deny') {
          return denied(review.reason)
        }
      }

      if (pre.permissionDecision === 'ask') {
        review = { ...review, action: 'ask' }
      }

      // A hook may relax a soft ask; these are the policy's own floor and stay asked
      const hardAsk =
        review.action === 'ask' &&
        (review.reason === 'dangerous' || review.reason === 'pilot-config')

      if (hardAsk && pre.permissionDecision === 'allow') {
        logWarn('hooks', 'a PreToolUse hook tried to allow a call the policy still asks about', {
          tool: call.name,
          reason: review.reason,
        })
      }

      if (review.action === 'ask' && (hardAsk || pre.permissionDecision !== 'allow')) {
        const permission = await deps.dispatch(
          'PermissionRequest',
          toolHookInput(call, {}, parent),
          ctx,
        )

        if (permission.permissionDecision === 'deny' || permission.blockReason) {
          return denied(permission.permissionReason ?? permission.blockReason)
        }

        if (permission.updatedPermissions !== undefined) {
          deps.savePermissions(permission.updatedPermissions)
        }

        // The floor holds for the permission hook too: it cannot allow what the policy asks
        if (permission.permissionDecision !== 'allow' || hardAsk) {
          if (signal.aborted) {
            return refused()
          }

          options.onApprovalWait?.(true)
          let decision: ChatApprovalDecision

          try {
            decision = await deps.askApproval({
              sessionId: deps.sessionId,
              pause: {
                partId: parent?.id ?? call.id,
                // The rule an "always" answer stores is keyed by the tool that actually ran
                tool: call.name,
                command: review.command,
                reason: review.reason,
                rememberable: review.scope !== null,
                ...(parent ? { via: parent.tool } : {}),
              },
              scope: review.scope,
              signal,
              notify: deps.notifyPause,
            })
          } finally {
            options.onApprovalWait?.(false)
          }

          if (decision === 'rejected') {
            return denied()
          }
        }
      }

      return { call, tool, parent }
    } catch (error) {
      return { call, tool, parent, output: messageOf(error), isError: true }
    }
  }

  const run = async (entry: PlannedCall, options: { signal: AbortSignal }) => {
    if (!entry.tool || entry.output !== undefined) {
      return
    }

    // A call queued behind the batch when the stop arrived is answered, not started
    if (options.signal.aborted) {
      entry.output = '[aborted before the tool was started]'
      entry.isError = true

      return
    }

    // Only the call itself is timed; an approval wait is not the command's time
    const startedAt = performance.now()
    let aborted = false

    const resolveMutationTarget = async (): Promise<{
      location: WorkspaceLocation
      backend: WorkspaceBackend | null
    } | null> => {
      if (entry.call.name !== 'edit' && entry.call.name !== 'write') {
        return null
      }

      const rawPath = (entry.call.arguments as { path?: unknown } | undefined)?.path

      if (typeof rawPath !== 'string' || !rawPath.trim()) {
        return null
      }

      const getBackend = deps.backendOf ?? safeBackendOf

      try {
        const initial = deps.resolvePath(rawPath)
        const backend = getBackend(initial.location.connectionId)
        const resolved =
          entry.call.name === 'edit'
            ? await resolveExistingPath(rawPath, deps.resolvePath, { backend })
            : initial

        return { location: resolved.location, backend }
      } catch {
        return null
      }
    }

    try {
      const target = await resolveMutationTarget()
      const executeWithSnapshot = async () => {
        // Before the call, never after: the earlier content is what a rollback restores
        await deps.captureBefore(entry.call.name, entry.call.arguments)

        return untilAborted(
          entry.tool!.execute(entry.call.id, entry.call.arguments, options.signal),
          options.signal,
        )
      }
      // Lock across both snapshot capture and tool execution so concurrent mutations stay ordered.
      const outcome = target
        ? await withFileMutationQueue(target.location, executeWithSnapshot, {
            backend: target.backend,
          })
        : await executeWithSnapshot()

      if (outcome === abortedTool) {
        entry.output = '[aborted before the tool returned a result]'
        entry.isError = true
        aborted = true
      } else {
        entry.output = toolOutputOf(outcome)
        const rawImages = toolImagesOf(outcome)

        if (entry.parent === undefined && rawImages.length > 0 && deps.fitImages) {
          const fitted = await deps.fitImages(rawImages)
          entry.images = cappedToolImages(fitted.images)

          if (fitted.notes.length > 0) {
            entry.output = [entry.output, fitted.notes.join(' ')].filter(Boolean).join('\n\n')
          }
        } else {
          entry.images = cappedToolImages(rawImages)
        }

        entry.isError = outcome.isError === true
        entry.structured = outcome.structuredContent

        const control = toolControlOf(outcome)

        if (control?.terminate === true && entry.isError !== true) {
          entry.terminate = true
        }
      }
    } catch (error) {
      // A throwing tool still gets its time recorded, and its message is what the model reads
      entry.output = messageOf(error)
      entry.isError = true
    } finally {
      entry.durationMs = Math.round(performance.now() - startedAt)
    }

    if (aborted) {
      return
    }

    const response = toolResponseOf(
      entry.call.name,
      entry.output ?? '',
      entry.isError === true,
      entry.call.arguments,
      entry.images ?? [],
    )
    try {
      const post = await deps.dispatch(
        entry.isError === true ? 'PostToolUseFailure' : 'PostToolUse',
        toolHookInput(entry.call, { tool_response: response }, entry.parent),
        deps.hookCtx(options.signal),
      )

      if (post.updatedToolOutput !== undefined && entry.isError !== true) {
        entry.output = post.updatedToolOutput
      }

      if (post.blockReason) {
        entry.output = `${entry.output ?? ''}\n\n[hook] ${post.blockReason}`
      }

      if (post.additionalContext.length) {
        entry.hookContext = post.additionalContext.join('\n\n')
      }
    } catch (error) {
      logWarn('hooks', `post-tool hook dispatch failed for ${entry.call.name}: ${messageOf(error)}`)
    }
  }

  return { clear, run }
}
