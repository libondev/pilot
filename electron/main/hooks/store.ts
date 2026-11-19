import type { ParsedHooks } from '../../../shared/hooks/config-schema.js'
import type {
  HookConfig,
  HookMatcherGroup,
  HookSource,
  HookState,
  HookView,
} from '../../../shared/hooks/types.js'
import type { FileState } from '../../../shared/settings/settings-schema.js'
import { statSync } from 'node:fs'
import path from 'node:path'
import { isRecord, messageOf } from '../../../shared/core/guards.js'
import { emptyHooksConfig } from '../../../shared/hooks/config-schema.js'
import {
  hooksFile,
  mergeHookSources,
  readHooks,
  readHooksAt,
} from '../../../shared/hooks/config.js'
import { ipcChannels } from '../../../shared/ipc/channels.js'
import { settingsKeys } from '../../../shared/settings/settings-keys.js'
import { readSettingsOr, updateSettings } from '../../../shared/settings/settings.js'
import { broadcastToWindows } from '../broadcast.js'
import { createFileStore, type FileStore } from '../file-store.js'
import { logWarn } from '../log.js'
import { hookRecords } from './records.js'
import { clearSessionHookEntries } from './session-hooks.js'

const empty: ParsedHooks = { config: emptyHooksConfig(), warnings: [] }
const globalStore: FileStore<ParsedHooks> = createFileStore(hooksFile(), readHooks, empty)

type CacheEntry = { mtimeMs: number; size: number; parsed: ParsedHooks; issue?: string }
const workspaceCache = new Map<string, CacheEntry>()
/** Roots seen this process, for the settings UI only: execution always uses the session's own roots. */
const seenRoots = new Set<string>()
const untrustedChecks = new Map<string, string[]>()

const normalizeRoot = (root: string) => path.resolve(root)

const workspaceFiles = (root: string): [string, HookSource][] => [
  [path.join(root, '.agents', 'hooks.json'), 'project'],
  [path.join(root, '.agents', 'hooks.local.json'), 'local'],
]

const readWorkspaceFile = (file: string, source: HookSource): ParsedHooks => {
  let stats: ReturnType<typeof statSync>

  try {
    stats = statSync(file)
  } catch {
    workspaceCache.delete(file)
    return empty
  }

  const cached = workspaceCache.get(file)

  if (cached && cached.mtimeMs === stats.mtimeMs && cached.size === stats.size) {
    return cached.parsed
  }

  try {
    const parsed = readHooksAt(file, source)
    workspaceCache.set(file, { mtimeMs: stats.mtimeMs, size: stats.size, parsed })
    return parsed
  } catch (error) {
    // A broken project file is kept as a warning instead of a silent empty layer: without it the
    // user sees "my hook stopped working" with nothing to point at
    const issue = messageOf(error)
    const next = workspaceCache.get(file)

    if (next?.issue !== issue) {
      logWarn('hooks', `failed to read ${file}`, error)
    }

    workspaceCache.set(file, { mtimeMs: stats.mtimeMs, size: stats.size, parsed: empty, issue })
    return empty
  }
}

const workspaceWarnings = (): string[] =>
  [...workspaceCache.entries()]
    .flatMap(([file, entry]) => (entry.issue ? [`${file}: ${entry.issue}`] : []))
    .sort()

export const trustedRoots = (): string[] => {
  const value = readSettingsOr()[settingsKeys.hooks.trustedWorkspaces]

  if (Array.isArray(value)) {
    return value.filter((entry): entry is string => typeof entry === 'string').map(normalizeRoot)
  }

  if (isRecord(value)) {
    return Object.entries(value)
      .filter(([, trusted]) => trusted === true)
      .map(([root]) => normalizeRoot(root))
  }

  return []
}

export const rememberRoots = (incoming: readonly string[]) => {
  for (const root of incoming) {
    seenRoots.add(normalizeRoot(root))
  }
}

/** Every root this process has touched: what the settings UI lists, never what a dispatch runs. */
export const knownRoots = (): string[] => [...seenRoots]

const workspaceSources = (
  roots: readonly string[],
): { source: HookSource; config: HookConfig }[] => {
  const trusted = new Set(trustedRoots())
  const sources: { source: HookSource; config: HookConfig }[] = []
  const seen = new Set<string>()

  for (const root of roots.map(normalizeRoot)) {
    if (seen.has(root) || !trusted.has(root)) {
      continue
    }

    seen.add(root)

    for (const [file, source] of workspaceFiles(root)) {
      sources.push({ source, config: readWorkspaceFile(file, source).config })
    }
  }

  return sources
}

/** `roots` scopes project/local layers to the session issuing the event; user hooks always apply. */
export const mergedConfig = (roots: readonly string[]): HookConfig =>
  mergeHookSources([
    { source: 'user', config: globalStore.get().value.config },
    ...workspaceSources(roots),
  ])

export const groupsFor = (
  event: keyof HookConfig['hooks'],
  roots: readonly string[],
): HookMatcherGroup[] => mergedConfig(roots).hooks[event] ?? []

export const hookState = (): FileState<HookState> => {
  const state = globalStore.get()
  const config = mergedConfig(knownRoots())
  const hooks: HookView[] = []

  for (const [event, groups] of Object.entries(config.hooks) as [
    HookState['hooks'][number]['event'],
    HookMatcherGroup[],
  ][]) {
    for (const group of groups) {
      for (const handler of group.hooks) {
        hooks.push({
          id: group.id,
          source: group.source,
          event,
          ...(group.matcher ? { matcher: group.matcher } : {}),
          handler,
        })
      }
    }
  }

  return {
    value: {
      hooks,
      warnings: [...state.value.warnings, ...workspaceWarnings()],
      trustedRoots: trustedRoots(),
      records: hookRecords(),
    },
    error: state.error,
  }
}

export const broadcastState = () => broadcastToWindows(ipcChannels.hooks.changed, hookState())

export const registerStore = () => globalStore.subscribe(() => broadcastState())

export const reloadUserHooks = () => globalStore.reload()

export const trustRoot = (root: string) => {
  const trusted = new Set(trustedRoots())
  trusted.add(normalizeRoot(root))
  updateSettings({ [settingsKeys.hooks.trustedWorkspaces]: [...trusted] })
  // Skill frontmatter hooks are registered once per session: trust has to be able to redo that
  untrustedChecks.clear()
  clearSessionHookEntries()
  broadcastState()
}

export const untrustRoot = (root: string) => {
  const normalized = normalizeRoot(root)
  const trusted = trustedRoots().filter((entry) => entry !== normalized)
  updateSettings({ [settingsKeys.hooks.trustedWorkspaces]: trusted })
  untrustedChecks.clear()
  clearSessionHookEntries()
  broadcastState()
}

export const untrustedWithHooks = (incoming: readonly string[]): string[] => {
  const normalized = incoming.map(normalizeRoot)
  const key = normalized.slice().sort().join('\n')
  const cached = untrustedChecks.get(key)

  if (cached) {
    return cached
  }

  const trusted = new Set(trustedRoots())
  const untrusted = normalized.filter(
    (root) =>
      !trusted.has(root) &&
      workspaceFiles(root).some(([file]) => {
        try {
          return statSync(file).size > 0
        } catch {
          return false
        }
      }),
  )

  untrustedChecks.set(key, untrusted)
  return untrusted
}

export const warnOnce = (message: string) => logWarn('hooks', message)
