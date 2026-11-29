import { appSettings } from '../use-app-settings.js'

/** Off only when the user turned it off: an absent key keeps the action available. */
export const isActionEnabled = (name: string) => appSettings.value.actionToggles[name] !== false
