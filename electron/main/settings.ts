import type {
  Settings,
  SettingsPatch,
  SettingsValue,
} from '../../shared/settings/settings-schema.js'
import { ipcMain } from 'electron'
import { clearContainerFrozenContext } from '../../shared/chat/chat-store.js'
import { defaultChatContainerId } from '../../shared/chat/chat.js'
import { isRecord } from '../../shared/core/guards.js'
import { ipcChannels } from '../../shared/ipc/channels.js'
import { settingsKeys } from '../../shared/settings/settings-keys.js'
import { readSettings, settingsFile } from '../../shared/settings/settings.js'
import { broadcastToWindows } from './broadcast.js'
import { pickPaths } from './dialogs.js'
import { downloadsDir } from './downloads.js'
import { createFileStore } from './file-store.js'
import { emitConfigChange } from './hooks/emit.js'
import { syncSleepBlocker } from './power-save.js'
import { invalidatePromptInputs } from './prompt-invalidation.js'
import { bindSettingsStore } from './settings-store.js'
import { writeSettings } from './settings-write.js'

// Everything crossing IPC is treated as unknown, including a patch from our own renderer: a value
// settings.json cannot hold would be written in a form the next read cannot parse. Exported because
// the pilot_config tool builds its patch from model arguments, which are just as untrusted.
export const asSettingValue = (value: unknown, key: string): SettingsValue => {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') {
    return value
  }

  if (typeof value === 'number' && Number.isFinite(value)) {
    return value
  }

  if (Array.isArray(value)) {
    return value.map((entry) => asSettingValue(entry, key))
  }

  if (isRecord(value)) {
    // Rebuilt here, so no prototype from the renderer survives into the file
    return Object.fromEntries(
      Object.entries(value).map(([name, entry]) => [name, asSettingValue(entry, key)]),
    )
  }

  throw new Error(`A value for "${key}" cannot be stored in settings.json.`)
}

// The settings file is flat, so a key that appears or disappears is a change on its own.
export const changedSettingKeys = (previous: Settings, next: Settings): string[] => {
  const keys = new Set([...Object.keys(previous), ...Object.keys(next)])

  return [...keys].filter((key) => JSON.stringify(previous[key]) !== JSON.stringify(next[key]))
}

const parsePatch = (value: unknown): SettingsPatch => {
  if (!isRecord(value)) {
    throw new Error('settings:update expects an object of key/value pairs.')
  }

  const patch: SettingsPatch = {}

  for (const [key, entry] of Object.entries(value)) {
    if (key.length === 0 || key.length > 128) {
      throw new Error(`settings:update received an invalid key: "${key}".`)
    }

    patch[key] = asSettingValue(entry, key)
  }

  return patch
}

export const registerSettings = () => {
  const settings = createFileStore<Settings>(settingsFile(), readSettings, {})

  bindSettingsStore(settings)
  ipcMain.handle(ipcChannels.settings.get, settings.get)
  ipcMain.handle(ipcChannels.settings.update, (_event, patch: unknown) =>
    writeSettings(parsePatch(patch)),
  )
  ipcMain.handle(ipcChannels.settings.pickFolder, async () => {
    const [picked] = await pickPaths({ properties: ['openDirectory'] })

    return picked ?? ''
  })
  ipcMain.handle(ipcChannels.settings.downloadsDir, () => downloadsDir())

  // A frozen prompt names the folder it was built for, so a different default folder makes every one
  // of them stale. The watcher reports a CLI or hand edit through this same callback.
  let previous = settings.get().value
  let defaultDir = previous[settingsKeys.workspace.defaultDir]
  let agentOverrides = JSON.stringify(previous[settingsKeys.agents.overrides] ?? null)
  let squadOverrides = JSON.stringify(previous[settingsKeys.squads.overrides] ?? null)

  settings.subscribe((state) => {
    broadcastToWindows(ipcChannels.settings.changed, state)
    emitConfigChange(settingsFile())

    const changedKeys = changedSettingKeys(previous, state.value)

    previous = state.value
    if (changedKeys.length > 0) {
      invalidatePromptInputs(changedKeys)
    }

    const next = state.value[settingsKeys.workspace.defaultDir]

    if (next !== defaultDir) {
      defaultDir = next
      clearContainerFrozenContext(defaultChatContainerId)
    }

    const nextOverrides = JSON.stringify(state.value[settingsKeys.agents.overrides] ?? null)

    if (nextOverrides !== agentOverrides) {
      agentOverrides = nextOverrides
      broadcastToWindows(ipcChannels.agents.changed, null)
    }

    const nextSquadOverrides = JSON.stringify(state.value[settingsKeys.squads.overrides] ?? null)

    if (nextSquadOverrides !== squadOverrides) {
      squadOverrides = nextSquadOverrides
      broadcastToWindows(ipcChannels.squads.changed, null)
    }

    if (changedKeys.includes(settingsKeys.window.preventSleepWhileRunning)) {
      syncSleepBlocker()
    }
  })
}
