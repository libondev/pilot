import type { HookEvent, HookInputLike, HookNotice } from '../../../shared/hooks/types.js'
import process from 'node:process'
import { ipcChannels } from '../../../shared/ipc/channels.js'
import { dataDir } from '../../../shared/storage/json-file.js'
import { broadcastToWindows } from '../broadcast.js'
import { logError } from '../log.js'
import { dispatch } from './dispatch.js'

type EmitContext = {
  signal?: AbortSignal
  sessionId?: string
  runId?: string
  cwd?: string
  roots?: readonly string[]
  notice?: (notice: HookNotice) => void
  onNotice?: (notice: HookNotice) => void
}

export const emitConfigChange = (filePath: string) => {
  const source = filePath.startsWith(dataDir()) ? 'user_settings' : 'project_settings'

  emitHookEvent('ConfigChange', { hook_event_name: 'ConfigChange', source, file_path: filePath })
}

/** Fire-and-forget for events that cannot change what the caller is about to do. */
export const emitHookEvent = (event: HookEvent, input: HookInputLike, ctx: EmitContext = {}) => {
  void dispatch(event, input, {
    signal: ctx.signal ?? new AbortController().signal,
    sessionId: ctx.sessionId ?? '',
    runId: ctx.runId ?? '',
    cwd: ctx.cwd ?? process.cwd(),
    roots: ctx.roots ?? [],
    notice: ctx.notice,
    onNotice: ctx.onNotice ?? ((notice) => broadcastToWindows(ipcChannels.hooks.notice, notice)),
  }).catch((error: unknown) => {
    logError('hooks', `failed to emit ${event}`, error)
  })
}
