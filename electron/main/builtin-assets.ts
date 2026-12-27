import { join } from 'node:path'
import process from 'node:process'

/**
 * Where the app's own markdown lives: files in the same format a user writes. `APP_ROOT` is set once
 * at startup (index.ts) — the project root in dev, the asar root when packaged — and `resources/builtin`
 * is listed in the builder's `files`, so `readFileSync` and `readdirSync` read it like any directory.
 */
const appRoot = () => process.env.APP_ROOT ?? process.cwd()

/** The slash commands shipped with the app, as `*.md` files. */
export const builtinCommandsDir = () => join(appRoot(), 'resources', 'builtin', 'commands')

/** Skills shipped with the app; the folder is empty until one is worth bundling. */
export const builtinSkillsDir = () => join(appRoot(), 'resources', 'builtin', 'skills')

/** Agents shipped with the app. */
export const builtinAgentsDir = () => join(appRoot(), 'resources', 'builtin', 'agents')

/** Squads shipped with the app. */
export const builtinSquadsDir = () => join(appRoot(), 'resources', 'builtin', 'squads')

/**
 * The static blocks of the system prompt: product behavior rather than user content, read-only and
 * with no override hook — a user who wants different behavior writes `~/.agents/AGENTS.md`.
 */
export const builtinSystemPromptDir = () => join(appRoot(), 'resources', 'builtin', 'system-prompt')
