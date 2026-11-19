import type { HookConfig, HookInput } from '../../../shared/hooks/types.js'
import { ipcMain } from 'electron'
import { AppError } from '../../../shared/core/app-error.js'
import { isRecord } from '../../../shared/core/guards.js'
import { parseHooksDraft } from '../../../shared/hooks/config-schema.js'
import { hooksFile, readHooks, saveHooks } from '../../../shared/hooks/config.js'
import { readSetupRequest, setupRequestFile } from '../../../shared/hooks/setup.js'
import { isHookEvent } from '../../../shared/hooks/types.js'
import { ipcChannels } from '../../../shared/ipc/channels.js'
import { createFileStore } from '../file-store.js'
import { dispatch } from './dispatch.js'
import { emitConfigChange, emitHookEvent } from './emit.js'
import { capHookOutput } from './output.js'
import { hookRunRecordOf } from './record.js'
import { clearHookRecords, recordHook } from './records.js'
import { killHookChildren, runHookHandler } from './runner.js'
import {
  broadcastState,
  hookState,
  registerStore,
  reloadUserHooks,
  trustRoot,
  untrustRoot,
} from './store.js'

const requireHookInput = (value: unknown): HookInput => {
  if (!isRecord(value) || !isHookEvent(value.hook_event_name)) {
    throw new AppError('hooks.test.invalidSample')
  }

  const cwd = typeof value.cwd === 'string' && value.cwd.trim() ? value.cwd : process.cwd()

  return {
    ...value,
    session_id: typeof value.session_id === 'string' ? value.session_id : 'cli-test',
    cwd,
  } as HookInput
}

export const registerHooks = () => {
  registerStore()

  const configChanged = () => emitConfigChange(hooksFile())

  let seenSetup = readSetupRequest()

  createFileStore(setupRequestFile(), readSetupRequest, 0).subscribe((state) => {
    const added = Math.max(0, Math.min(10, state.value - seenSetup))
    seenSetup = state.value

    for (let index = 0; index < added; index += 1) {
      emitHookEvent('Setup', { hook_event_name: 'Setup', source: 'init' })
    }
  })

  ipcMain.handle(ipcChannels.hooks.get, () => hookState())
  ipcMain.handle(ipcChannels.hooks.records, () => hookState().value.records)
  ipcMain.handle(ipcChannels.hooks.runs, () => hookState().value.records)
  ipcMain.handle(ipcChannels.hooks.clearRecords, () => {
    clearHookRecords()
    broadcastState()
    return hookState()
  })

  ipcMain.handle(ipcChannels.hooks.save, (_event, value: unknown) => {
    const config = parseHooksDraft(value)
    saveHooks(config)
    reloadUserHooks()
    broadcastState()
    configChanged()
    return hookState()
  })

  ipcMain.handle(ipcChannels.hooks.delete, (_event, id: unknown) => {
    if (typeof id !== 'string') {
      return hookState()
    }

    const config: HookConfig = readHooks().config
    const next: HookConfig = {
      version: 1,
      hooks: {},
    }

    for (const [event, groups] of Object.entries(config.hooks)) {
      const kept = groups.filter((group) => group.id !== id)

      if (kept.length) {
        Object.assign(next.hooks, { [event]: kept })
      }
    }

    if (JSON.stringify(next.hooks) !== JSON.stringify(config.hooks)) {
      saveHooks(next)
      reloadUserHooks()
      broadcastState()
      configChanged()
    }

    return hookState()
  })

  ipcMain.handle(ipcChannels.hooks.trust, (_event, root: unknown) => {
    if (typeof root === 'string' && root.trim()) {
      trustRoot(root)
      configChanged()
    }

    return hookState()
  })

  ipcMain.handle(ipcChannels.hooks.untrust, (_event, root: unknown) => {
    if (typeof root === 'string' && root.trim()) {
      untrustRoot(root)
      configChanged()
    }

    return hookState()
  })

  ipcMain.handle(ipcChannels.hooks.test, async (_event, id: unknown, sample: unknown) => {
    if (typeof id !== 'string') {
      throw new AppError('hooks.test.invalidId')
    }

    const input = requireHookInput(sample)
    const found = hookState()
      .value.hooks.filter((view) => view.id === id)
      .map((view) => ({ handler: view.handler, source: view.source }))
      .at(0)

    if (!found) {
      throw new AppError('hooks.test.notFound')
    }

    const result = await runHookHandler(input, found.handler, found.source, {
      signal: new AbortController().signal,
      cwd: input.cwd,
    })
    const capped = capHookOutput(result, input.session_id)
    const record = hookRunRecordOf(capped, input.hook_event_name)

    recordHook(record)
    return record
  })

  ipcMain.handle(ipcChannels.hooks.expandPrompt, async (_event, value: unknown) => {
    if (typeof value !== 'string') {
      throw new AppError('hooks.test.invalidSample')
    }

    const outcome = await dispatch(
      'UserPromptExpansion',
      { hook_event_name: 'UserPromptExpansion', prompt: value },
      {
        signal: new AbortController().signal,
        sessionId: '',
        runId: '',
        cwd: process.cwd(),
        roots: [],
      },
    )

    return {
      text: [value, ...outcome.additionalContext].filter(Boolean).join('\n\n'),
      ...(outcome.blockReason ? { blockReason: outcome.blockReason } : {}),
    }
  })
}

export const stopHooks = () => killHookChildren()
