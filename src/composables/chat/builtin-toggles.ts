import { appSettings } from '../use-app-settings.js'

/** Off only when the user turned it off: an absent key keeps the action available. */
export const isActionEnabled = (name: string) => appSettings.value.actionToggles[name] !== false

/** Built-ins are markdown files under `resources/builtin/commands`; only their on/off switch is code. */
export const isBuiltinEnabled = (name: string) => appSettings.value.commandToggles[name] !== false
