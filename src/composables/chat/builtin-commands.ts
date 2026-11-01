import { appSettings } from '../use-app-settings.js'

/**
 * Built-in commands are markdown files under `resources/builtin/commands`, read and expanded exactly
 * like a file the user wrote. The only thing that stays in code is their switch: the composer and the
 * settings page both ask this one question.
 */

/** Off only when the user turned it off: an absent key keeps the command available. */
export const isBuiltinEnabled = (name: string) => appSettings.value.commandToggles[name] !== false
