import { appSettings } from '../use-app-settings.js'

/** Built-ins are markdown files under `resources/builtin/commands`; only their on/off switch is code. */

/** Off only when the user turned it off: an absent key keeps the command available. */
export const isBuiltinEnabled = (name: string) => appSettings.value.commandToggles[name] !== false
