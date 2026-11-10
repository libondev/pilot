import type { NamedRoot } from '../../../shared/chat/workspace-roots.js'
import type { ToolInfo } from '../../../shared/tools/tool-catalog.js'
import type { DeferredTool, ToolHost, ToolModule, Toolset } from './types.js'
import type { AgentTool } from '@earendil-works/pi-agent-core'
import { ipcMain } from 'electron'
import { isRecord } from '../../../shared/core/guards.js'
import { ipcChannels } from '../../../shared/ipc/channels.js'
import { settingsKeys } from '../../../shared/settings/settings-keys.js'
import { readSettingsOr } from '../../../shared/settings/settings.js'
import { readToolLimit } from '../../../shared/tools/tool-limits.js'
import { createPathResolver } from './paths.js'
import { toolModules } from './registry.js'
import { createToolSearchModule, toolSearchName, type SearchableTool } from './tool-search.js'
import { registerWebSearchSettings } from './web-search-settings.js'

/**
 * The only surface the run engine and the IPC layer see: a tool set resolved for one host, and the
 * catalog the settings page lists. Implementations stay behind registry.ts and its modules.
 */

type ToolToggles = Record<string, boolean>

type ToolSettings = {
  toggles: ToolToggles
  /** Declare only the core tools and let the model load the rest on demand. */
  lazy: boolean
  /** How far one run may go before it pauses and asks the user whether to keep calling tools. */
  maxRounds: number
  maxCalls: number
  /** How many times the user may extend it; 0 stops at the limit without asking. */
  maxExtensions: number
}

/** An unreadable or hand-edited settings file falls back to the defaults, never to an error. */
const readToolSettings = (): ToolSettings => {
  const raw = readSettingsOr()
  const stored = raw[settingsKeys.tools.toggles]

  return {
    toggles: isRecord(stored)
      ? (Object.fromEntries(
          Object.entries(stored).filter(([, value]) => typeof value === 'boolean'),
        ) as ToolToggles)
      : {},
    lazy: raw[settingsKeys.tools.lazy] !== false,
    maxRounds: readToolLimit(raw[settingsKeys.tools.maxRounds], 'maxRounds'),
    maxCalls: readToolLimit(raw[settingsKeys.tools.maxCalls], 'maxCalls'),
    maxExtensions: readToolLimit(raw[settingsKeys.tools.maxExtensions], 'maxExtensions'),
  }
}

/** Read per run rather than frozen with the prompt: a change applies to the next message. */
export const toolLimits = () => {
  const { maxRounds, maxCalls, maxExtensions } = readToolSettings()

  return { maxRounds, maxCalls, maxExtensions }
}

/**
 * A locked tool ignores the override, so a hand-edited or CLI-written settings file cannot disable
 * something the app needs. An absent override otherwise keeps the module's default, which is what
 * makes adding a tool need no migration.
 */
const isEnabled = (module: ToolModule, toggles: ToolToggles) =>
  module.locked === true || (toggles[module.name] ?? module.defaultEnabled ?? true)

/** The index carries one line per tool, so its first sentence and a hard cap are enough. */
const summaryLimit = 200

const summaryOf = (description: string) => {
  // One entry is one line, and an MCP server is free to send its description with line breaks
  const text = description.replace(/\s+/g, ' ').trim()
  const end = text.indexOf('. ')
  // A description with no sentence break would otherwise reach the prompt whole
  const sentence = end === -1 ? text : text.slice(0, end + 1)

  return sentence.length > summaryLimit ? `${sentence.slice(0, summaryLimit)}…` : sentence
}

/**
 * Tools a conversation loaded earlier, so a load survives the turns of that conversation instead of
 * being redone before every message. Memory only: a restart starts each conversation from the core
 * set again, and the model simply loads what it needs when it gets there.
 */
const loadedBySession = new Map<string, Set<string>>()

/** Drops what a deleted conversation loaded; called with the run it belonged to. */
export const forgetLoadedTools = (sessionId: string) => {
  loadedBySession.delete(sessionId)
}

type ResolveOptions = {
  sessionId: string
  /**
   * The declarations this conversation sent on its first turn, `tool_search` included when it had one.
   * Present from the second turn on: the set is then rebuilt from this list instead of the current
   * settings, because a request prefix that changes — one tool turned on or off — makes the provider
   * drop everything it had cached. A new conversation is what applies a toggle.
   */
  frozen?: readonly string[]
  /**
   * Called with the tools a load just made available. The run declares them on its next request;
   * without this the model would hold names it cannot call.
   */
  onLoaded?: (tools: Toolset['tools']) => void
  /**
   * Restricts the set to these names, enabled or not. A sub-agent's run builds a tool set of its
   * own from this, which is how its whitelist stays a property of the run rather than of the
   * conversation.
   */
  only?: readonly string[]
}

/**
 * This run's tools. The settings file is read once per call, so a toggle or the lazy switch changes
 * the next message and nothing mid-turn.
 */
export const resolveTools = (host: ToolHost, options: ResolveOptions): Toolset => {
  const { toggles, lazy } = readToolSettings()
  // Read once: a server that finishes connecting mid-turn must not change this run's declarations
  const modules = toolModules()
  const active = modules.filter(
    (module) => isEnabled(module, toggles) && (!options.only || options.only.includes(module.name)),
  )
  const frozen = options.frozen
  const byName = new Map(modules.map((module) => [module.name, module]))
  const previouslyLoaded = lazy ? loadedBySession.get(options.sessionId) : undefined

  // A sub-agent's whitelist is the whole declaration: it has no way to load anything later
  const isDeclared = (module: ToolModule) =>
    options.only !== undefined ||
    !lazy ||
    module.core === true ||
    previouslyLoaded?.has(module.name) === true

  // A frozen list is the whole answer, disabled tools included: they stay declared so the prefix is
  // unchanged, and `disabled` is what refuses the call when the model asks for one anyway.
  const declared =
    frozen?.flatMap((name) => {
      const module = byName.get(name)

      return module ? [module] : []
    }) ?? active.filter(isDeclared)
  const declaredNames = new Set(declared.map((module) => module.name))
  // Built once, so the index and the load that follows share the same object
  const pending = new Map(
    active
      .filter((module) => !declaredNames.has(module.name))
      .map((module) => [module.name, module.create(host)] as const),
  )
  // Mutable for the whole run: a second load must not forget what the first one added
  const loadedNames = new Set(previouslyLoaded)

  const load = (names: readonly string[]) => {
    const added: Toolset['tools'] = []
    const already: string[] = []
    const unknown: string[] = []
    // Pull in companions that are still loadable; a set keeps a name asked for twice from being
    // reported as both added and already loaded
    const requests = [
      ...new Set(
        names.flatMap((name) => {
          const companions = pending.has(name) ? (byName.get(name)?.loadsWith ?? []) : []

          return [name, ...companions.filter((companion) => pending.has(companion))]
        }),
      ),
    ]

    for (const name of requests) {
      const tool = pending.get(name)

      if (!tool) {
        if (declaredNames.has(name) || loadedNames.has(name)) {
          already.push(name)
        } else {
          unknown.push(name)
        }

        continue
      }

      pending.delete(name)
      loadedNames.add(name)
      added.push(tool)
    }

    if (added.length) {
      loadedBySession.set(options.sessionId, loadedNames)
      options.onLoaded?.(added)
    }

    return { added, already, unknown }
  }

  const catalog = (): DeferredTool[] =>
    [...pending.entries()]
      .map(([name, tool]) => ({
        name,
        description: summaryOf(tool.description),
        serverId: byName.get(name)?.serverId,
      }))
      // Built-ins first, so a server's tools cannot crowd the summarised part of the index
      .sort(
        (left, right) =>
          Number(Boolean(left.serverId)) - Number(Boolean(right.serverId)) ||
          left.name.localeCompare(right.name),
      )
  const tools = declared.map((module) => module.create(host))
  // A frozen conversation keeps `tool_search` exactly where it was: it is the last declaration on
  // the first turn, so its presence is decided by that list rather than by what is left to load.
  const withToolSearch = frozen ? frozen.includes(toolSearchName) : pending.size > 0

  if (withToolSearch) {
    tools.push(
      createToolSearchModule({
        load,
        // The ranker reads the full description and schema; the prompt index keeps its summaries
        searchable: (): SearchableTool[] =>
          [...pending.values()].map((tool) => ({
            name: tool.name,
            description: tool.description,
            parameters: tool.parameters,
          })),
        // Read live, so a query after a load does not offer what is already there
        active: () => [...declaredNames, ...loadedNames],
      }).create(host),
    )
  }

  // Built before any load can take one out of `pending`: a declaration that arrives through the
  // transcript has to stay executable for the rest of the run
  const available = new Map<string, AgentTool<any>>(tools.map((tool) => [tool.name, tool]))

  for (const tool of pending.values()) {
    available.set(tool.name, tool)
  }

  return {
    tools,
    // A snapshot: the prompt is built once per run and must not describe later loads
    deferred: catalog(),
    // The prompt is frozen on a conversation's first turn. Take every enabled tool, not just the
    // declared ones, or a deferred tool's guideline would never appear in that frozen prompt.
    guidelines: active.flatMap((module) => (module.guideline ? [module.guideline] : [])),
    names: tools.map((tool) => tool.name),
    available,
    disabled: new Set(
      modules.filter((module) => !isEnabled(module, toggles)).map((module) => module.name),
    ),
  }
}

/** A host for the callers that only need declarations: nothing may ask or notify through it. */
const declarationHost = (roots: readonly NamedRoot[]): ToolHost => ({
  cwd: roots[0]?.path ?? process.cwd(),
  resolvePath: createPathResolver(roots),
  roots,
  notify: () => undefined,
  ask: () => {
    throw new Error('A tool declaration cannot ask the user anything.')
  },
  setTodos: () => undefined,
})

/**
 * The declarations alone, for the token estimate of a conversation that is not running. Building a
 * tool is pure, so this measures exactly what the next run of that tool set would send — including
 * whatever the conversation had already loaded.
 */
export const declaredTools = (
  roots: readonly NamedRoot[],
  sessionId: string,
  frozen?: readonly string[],
): Toolset => resolveTools(declarationHost(roots), { sessionId, frozen })

/** The settings page's list: every registered tool with the state the toggles give it. */
const toolCatalog = (): ToolInfo[] => {
  const { toggles } = readToolSettings()

  return toolModules().map((module) => ({
    name: module.name,
    group: module.group,
    enabled: isEnabled(module, toggles),
    locked: module.locked === true,
    core: module.core === true,
    ...(module.serverId ? { serverId: module.serverId } : {}),
    ...(module.displayName ? { displayName: module.displayName } : {}),
    ...(module.description ? { description: module.description } : {}),
  }))
}

export const registerTools = () => {
  ipcMain.handle(ipcChannels.tools.list, () => toolCatalog())
  registerWebSearchSettings()
}
