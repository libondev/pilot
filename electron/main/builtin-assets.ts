import { join } from 'node:path'

/**
 * Where the app's own markdown lives. The built-in modes, commands and skills are files in the same
 * format a user writes, so changing one is editing text rather than code.
 *
 * `APP_ROOT` is set once at startup (index.ts): the project root in dev, the asar root when
 * packaged. `resources/builtin` is listed in the builder's `files`, which puts the folder inside the
 * archive, where `readFileSync` and `readdirSync` read it like any other directory.
 */
const appRoot = () => process.env.APP_ROOT ?? process.cwd()

/** The modes shipped with the app, as `*.mode.md` files. */
export const builtinModesDir = () => join(appRoot(), 'resources', 'builtin', 'modes')

/** The slash commands shipped with the app, as `*.md` files. */
export const builtinCommandsDir = () => join(appRoot(), 'resources', 'builtin', 'commands')

/** Skills shipped with the app; the folder is empty until one is worth bundling. */
export const builtinSkillsDir = () => join(appRoot(), 'resources', 'builtin', 'skills')

/**
 * The static blocks of the system prompt. Product behavior rather than user content: read-only, with
 * no user-facing copy and no override hook — a user who wants different behavior writes
 * `~/.agents/AGENTS.md`, which the prompt already puts at a higher precedence.
 */
export const builtinSystemPromptDir = () => join(appRoot(), 'resources', 'builtin', 'system-prompt')
