import type { AgentProfile } from '../../../shared/agents/profile.js'
import type { NamedRoot } from '../../../shared/chat/workspace-labels.js'
import type { AgentToolSnapshot, ToolInfo, ToolMode } from '../../../shared/tools/tool-catalog.js'
import type { ToolLimits } from '../../../shared/tools/tool-limits.js'
import type { DeferredTool, ToolHost, ToolModule, Toolset } from './types.js'
import type { AgentTool } from '@earendil-works/pi-agent-core'
import { ipcMain } from 'electron'
import { narrowToolMode } from '../../../shared/agents/profile.js'
import { ipcChannels } from '../../../shared/ipc/channels.js'
import { settingsKeys } from '../../../shared/settings/settings-keys.js'
import { delegateName, subagentName } from '../../../shared/tools/delegate.js'
import {
  defaultToolMode,
  isMcpToolPattern,
  parseToolModes,
  toolAllowed,
  toolModeFor,
} from '../../../shared/tools/tool-catalog.js'
import { readToolLimit, readToolLimitsEnabled } from '../../../shared/tools/tool-limits.js'
import { currentSettings } from '../settings-store.js'
import { workspacePathOptions } from '../workspace/registry.js'
import { createPathResolver } from './paths.js'
import { toolModules } from './registry.js'
import { createToolSearchModule, toolSearchName, type SearchableTool } from './tool-search.js'
import { isCallableBy } from './types.js'
import { registerWebKeySettings } from './web-key-settings.js'

/**
 * The only surface the run engine and the IPC layer see: a tool set for one host, and the catalog the
 * settings page lists.
 */

type ToolToggles = Record<string, ToolMode>

type ToolSettings = {
  toggles: ToolToggles
  /** False when the user turned the budget off, which leaves the three numbers below unused. */
  limitsEnabled: boolean
  /** How far one run may go before it pauses and asks the user whether to keep calling tools. */
  maxRounds: number
  maxCalls: number
  /** How many times the user may extend it; 0 stops at the limit without asking. */
  maxExtensions: number
}

/** An unreadable or hand-edited settings file falls back to the defaults, never to an error. */
const readToolSettings = (): ToolSettings => {
  const raw = currentSettings()

  return {
    toggles: parseToolModes(raw[settingsKeys.tools.toggles]),
    limitsEnabled: readToolLimitsEnabled(raw[settingsKeys.tools.limitsEnabled]),
    maxRounds: readToolLimit(raw[settingsKeys.tools.maxRounds], 'maxRounds'),
    maxCalls: readToolLimit(raw[settingsKeys.tools.maxCalls], 'maxCalls'),
    maxExtensions: readToolLimit(raw[settingsKeys.tools.maxExtensions], 'maxExtensions'),
  }
}

/** Read per run rather than frozen with the prompt: a change applies to the next message. */
export const toolLimits = (): ToolLimits => {
  const { limitsEnabled, maxRounds, maxCalls, maxExtensions } = readToolSettings()

  return { limitsEnabled, maxRounds, maxCalls, maxExtensions }
}

/** The global per-tool modes as the settings page wrote them, before the agent's narrowing. */
const readToolToggles = (): Record<string, ToolMode> => readToolSettings().toggles

/** The modes and allowlist an agent conversation applies on its next run, narrowed by the global toggles. */
export const agentToolSnapshot = (profile: AgentProfile): AgentToolSnapshot => {
  const toggles = readToolToggles()
  const modes: Record<string, ToolMode> = {}
  const allow = Object.keys(profile.tools)

  for (const module of toolModules()) {
    if (module.locked === true) {
      modes[module.name] = 'always'
      continue
    }

    const mode = toolModeFor(profile.tools, module.name)

    if (mode === undefined) {
      modes[module.name] = 'off'
      continue
    }

    modes[module.name] = narrowToolMode(modeOf(module, toggles), mode)
  }

  // A pattern mode applies to tools that register later; an exact inherit follows the global mode.
  for (const name of allow) {
    if (isMcpToolPattern(name)) {
      if (profile.tools[name] !== 'inherit') {
        modes[name] = profile.tools[name]
      }

      continue
    }

    modes[name] ??= narrowToolMode(toggles[name] ?? defaultToolMode, profile.tools[name])
  }

  // Enabling `delegate` brings its companion `subagent` control tool unless explicitly configured.
  const delegateMode = modes[delegateName]

  if (delegateMode && delegateMode !== 'off' && profile.tools[subagentName] === undefined) {
    modes[subagentName] = delegateMode

    if (!allow.includes(subagentName)) {
      allow.push(subagentName)
    }
  }

  return { modes, allow }
}

/**
 * A locked tool ignores the override, so a hand-edited settings file cannot disable something the app
 * needs. An absent override keeps the module's default, so adding a tool needs no migration.
 */
const modeOf = (module: ToolModule, toggles: ToolToggles): ToolMode =>
  module.locked === true
    ? 'always'
    : (toolModeFor(toggles, module.name) ?? module.defaultMode ?? defaultToolMode)

/** The effective mode a tool gets in this conversation, after agent narrowing and global toggles. */
export const toolModeOf = (
  name: string,
  options: { modes?: Record<string, ToolMode>; allow?: readonly string[] | null } = {},
): ToolMode | undefined => {
  const module = toolModules().find((entry) => entry.name === name)

  if (!module) {
    return undefined
  }

  if (!toolAllowed(module, options.allow)) {
    return 'off'
  }

  return modeOf(module, options.modes ?? readToolSettings().toggles)
}

/** Builds named model-facing tools for a run that unlocks them mid-turn. */
export const createToolsByNames = (host: ToolHost, names: readonly string[]): AgentTool<any>[] =>
  toolModules()
    .filter((module) => names.includes(module.name) && isCallableBy(module.callers, 'model'))
    .map((module) => module.create(host))

/** The index carries one line per tool, so its first sentence and a hard cap are enough. */
const summaryLimit = 200

const summaryOf = (description: string) => {
  // An MCP server is free to send its description with line breaks
  const text = description.replace(/\s+/g, ' ').trim()
  const end = text.indexOf('. ')
  const sentence = end === -1 ? text : text.slice(0, end + 1)

  return sentence.length > summaryLimit ? `${sentence.slice(0, summaryLimit)}…` : sentence
}

type ResolveOptions = {
  /**
   * The declarations the conversation sent on its first turn, `tool_search` included when it had one.
   * Later turns rebuild from this list, not the current settings: a changed prefix drops the cache.
   */
  frozen?: readonly string[]
  /**
   * Tools the conversation's replayed transcript already declares through an earlier load. The replay
   * is the only memory: a rollback drops that message, so the tool becomes searchable again.
   */
  loaded?: readonly string[]
  /** Called with the tools a load just made available, so the run declares them on its next request. */
  onLoaded?: (tools: Toolset['tools']) => void
  /** Restricts the set to these names, enabled or not: a sub-agent's run builds its tools from this. */
  only?: readonly string[]
  /**
   * The whole mode map instead of the global toggles: an agent passes the current snapshot of its
   * profile narrowed by the global toggles.
   */
  modes?: Record<string, ToolMode>
  /** The names an agent allowed, so a later-registered tool cannot pass; locked tools ignore the list. */
  allow?: readonly string[] | null
  /** Tools suppressed for this conversation regardless of toggles or allowlists. */
  exclude?: readonly string[]
}

export const resolveTools = (host: ToolHost, options: ResolveOptions): Toolset => {
  // An agent's frozen map replaces the global one wholesale; the settings file is read once per call
  const toggles = options.modes ?? readToolSettings().toggles
  // Read once: a server that finishes connecting mid-turn must not change this run's declarations
  const excluded = new Set(options.exclude)
  const modules = toolModules().filter((module) => !excluded.has(module.name))
  const allowed = (module: ToolModule) => toolAllowed(module, options.allow)
  const active = modules.filter((module) =>
    options.only
      ? options.only.includes(module.name)
      : allowed(module) && modeOf(module, toggles) !== 'off',
  )
  const modelActive = active.filter((module) => isCallableBy(module.callers, 'model'))
  const scriptOnlyActive = active.filter(
    (module) => !isCallableBy(module.callers, 'model') && isCallableBy(module.callers, 'tools'),
  )
  const frozen = options.frozen
  const byName = new Map(modules.map((module) => [module.name, module]))
  // Mutable for the whole run: a second load must not forget what the first one added
  const loadedNames = new Set(options.loaded)

  // A sub-agent's whitelist is the whole declaration: it has no way to load anything later
  const isDeclared = (module: ToolModule) =>
    options.only !== undefined ||
    modeOf(module, toggles) === 'always' ||
    loadedNames.has(module.name)

  // A frozen list is the whole top-level answer, disabled tools included: they stay declared so
  // the prefix is unchanged, and `disabled` refuses the call.
  const declared =
    frozen?.flatMap((name) => {
      const module = byName.get(name)

      return module && isCallableBy(module.callers, 'model') ? [module] : []
    }) ?? modelActive.filter(isDeclared)
  const declaredNames = new Set(declared.map((module) => module.name))

  // A tool enabled as `always` after the list froze is announced through the transcript instead
  // of widening the frozen top-level list; a disabled declaration stays frozen and is refused.
  const autoDeclared =
    frozen && options.only === undefined
      ? modelActive.filter(
          (module) =>
            !declaredNames.has(module.name) &&
            !loadedNames.has(module.name) &&
            modeOf(module, toggles) === 'always',
        )
      : []

  for (const module of autoDeclared) {
    loadedNames.add(module.name)
  }

  // Built once, so the index and the load that follows share the same object. A tool declared by the
  // transcript replay is already declared to the model, so it stays out of the searchable pool.
  const pending = new Map(
    modelActive
      .filter((module) => !declaredNames.has(module.name) && !loadedNames.has(module.name))
      .map((module) => [module.name, module.create(host)] as const),
  )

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
  const hasMcpPattern =
    options.allow?.some((name) => isMcpToolPattern(name) && toolModeFor(toggles, name) !== 'off') ??
    false
  const hasOpenCatalog = options.allow == null
  // Open-catalog conversations keep `tool_search` up front for tools registered or enabled later;
  // an explicit allowlist without lazy tools or MCP patterns omits it until an edit adds one.
  let topLevelToolSearch: boolean

  if (frozen) {
    topLevelToolSearch = frozen.includes(toolSearchName)
  } else if (options.only === undefined && hasOpenCatalog) {
    topLevelToolSearch = true
  } else {
    topLevelToolSearch = pending.size > 0 || hasMcpPattern
  }
  const searchNeeded =
    topLevelToolSearch || loadedNames.has(toolSearchName) || pending.size > 0 || hasMcpPattern
  const autoToolSearch =
    searchNeeded &&
    !topLevelToolSearch &&
    !loadedNames.has(toolSearchName) &&
    options.only === undefined

  const toolSearchTool = searchNeeded
    ? createToolSearchModule({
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
      }).create(host)
    : undefined

  if (toolSearchTool && topLevelToolSearch) {
    tools.push(toolSearchTool)
  }

  // Without a reachable `tool_search` the pending tools cannot reach the model, so leave them out
  // of the prompt blocks; otherwise a frozen conversation would describe tools it cannot search.
  const reachable = searchNeeded
    ? modelActive
    : modelActive.filter((module) => !pending.has(module.name))

  // Built before any load can take one out of `pending`: a declaration that arrives through the
  // transcript has to stay executable for the rest of the run
  const available = new Map<string, AgentTool<any>>(tools.map((tool) => [tool.name, tool]))
  const loadedTools = new Map<string, AgentTool<any>>()

  for (const module of modelActive) {
    if (!loadedNames.has(module.name) || declaredNames.has(module.name)) {
      continue
    }

    const tool = module.create(host)
    loadedTools.set(tool.name, tool)
    available.set(tool.name, tool)
  }

  for (const tool of pending.values()) {
    available.set(tool.name, tool)
  }

  // Script-only tools stay out of top-level model declarations and tool_search, yet remain callable
  // from codemode scripts and enforced through the gate.
  for (const module of scriptOnlyActive) {
    available.set(module.name, module.create(host))
  }

  if (toolSearchTool && !topLevelToolSearch) {
    available.set(toolSearchTool.name, toolSearchTool)
  }

  const additions = autoDeclared.flatMap((module) => {
    const tool = loadedTools.get(module.name)

    return tool ? [tool] : []
  })

  if (autoToolSearch && toolSearchTool) {
    additions.push(toolSearchTool)
  }

  // Declarations that are no longer enabled or registered stay on their list and are reported
  // through the prompt update instead of being removed from the frozen top-level array.
  const visible = [...new Set<string>([...(frozen ?? []), ...loadedNames])]
  const activeNames = new Set(active.map((module) => module.name))
  const unavailable = visible.filter((name) =>
    name === toolSearchName ? !searchNeeded : !activeNames.has(name),
  )

  const reachableNames = new Set(reachable.map((module) => module.name))

  return {
    tools,
    additions,
    // A snapshot: the prompt is built once per run and must not describe later loads
    deferred: searchNeeded ? catalog() : [],
    unavailable,
    // Every enabled tool the model can reach contributes its guideline, or a deferred tool's would
    // never appear.
    guidelines: reachable.flatMap((module) => {
      if (!module.guideline) {
        return []
      }

      const text =
        typeof module.guideline === 'function' ? module.guideline(reachableNames) : module.guideline

      return text ? [text] : []
    }),
    names: tools.map((tool) => tool.name),
    available,
    disabled: new Set(
      modules
        .filter((module) => !allowed(module) || modeOf(module, toggles) === 'off')
        .map((module) => module.name),
    ),
  }
}

/**
 * Whether a call of this tool may run again after a crash: only read-only tools say so. Everything
 * else, MCP tools and unknown names included, may have changed something before the process died.
 */
export const toolReplayOf = (name: string): 'safe' | 'unsafe' => {
  if (name === toolSearchName) {
    return 'safe'
  }

  const module = toolModules().find((entry) => entry.name === name)

  return module?.replay === 'safe' ? 'safe' : 'unsafe'
}

/** A host for the callers that only need declarations: nothing may ask or notify through it. */
const declarationHost = (roots: readonly NamedRoot[]): ToolHost => ({
  cwd: roots[0]?.path ?? process.cwd(),
  resolvePath: createPathResolver(roots, workspacePathOptions()),
  roots,
  notify: () => undefined,
  ask: () => {
    throw new Error('A tool declaration cannot ask the user anything.')
  },
  setTodos: () => undefined,
})

/** Whether a tool can run in this conversation (directly declared or loadable via `tool_search`). */
export const isToolReachable = (
  name: string,
  options: {
    frozen?: readonly string[]
    modes?: Record<string, ToolMode>
    allow?: readonly string[] | null
  } = {},
): boolean => {
  const module = toolModules().find((entry) => entry.name === name)

  if (!module) {
    return false
  }

  const toggles = options.modes ?? readToolSettings().toggles

  if (!toolAllowed(module, options.allow) || modeOf(module, toggles) === 'off') {
    return false
  }

  if (options.frozen) {
    return options.frozen.includes(name) || options.frozen.includes(toolSearchName)
  }

  return true
}

/**
 * The declarations alone, for the token estimate of a conversation that is not running. Building a
 * tool is pure, so this measures exactly what that tool set's next run would send.
 */
export const declaredTools = (
  roots: readonly NamedRoot[],
  frozen?: readonly string[],
  agentTools?: AgentToolSnapshot,
): Toolset =>
  resolveTools(declarationHost(roots), {
    frozen,
    modes: agentTools?.modes,
    allow: agentTools?.allow,
  })

/** The settings page's list: every registered tool with the state the toggles give it. */
const toolCatalog = (): ToolInfo[] => {
  const { toggles } = readToolSettings()

  return toolModules().map((module) => ({
    name: module.name,
    group: module.group,
    mode: modeOf(module, toggles),
    defaultMode: module.defaultMode ?? defaultToolMode,
    locked: module.locked === true,
    ...(module.serverId ? { serverId: module.serverId } : {}),
    ...(module.displayName ? { displayName: module.displayName } : {}),
    ...(module.description ? { description: module.description } : {}),
  }))
}

export const registerTools = () => {
  ipcMain.handle(ipcChannels.tools.list, () => toolCatalog())
  registerWebKeySettings()
}
