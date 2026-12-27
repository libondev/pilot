import type { ParsedHooks } from '../../../shared/hooks/config-schema.js'
import type {
  HookConfig,
  HookMatcherGroup,
  HookSource,
  HookState,
  HookTrustedRoot,
  HookView,
} from '../../../shared/hooks/types.js'
import type { FileState } from '../../../shared/settings/settings-schema.js'
import type { ConnectionId } from '../../../shared/workspace/connections.js'
import { statSync } from 'node:fs'
import path, { posix } from 'node:path'
import { isRecord, messageOf } from '../../../shared/core/guards.js'
import { emptyHooksConfig } from '../../../shared/hooks/config-schema.js'
import {
  hooksFile,
  mergeHookSources,
  parseHooksText,
  readHooks,
  readHooksAt,
} from '../../../shared/hooks/config.js'
import { ipcChannels } from '../../../shared/ipc/channels.js'
import { settingsKeys } from '../../../shared/settings/settings-keys.js'
import { isLocalConnectionId, localConnectionId } from '../../../shared/workspace/connections.js'
import { broadcastToWindows } from '../broadcast.js'
import { createFileStore, type FileStore } from '../file-store.js'
import { logWarn } from '../log.js'
import { currentSettings } from '../settings-store.js'
import { writeSettings } from '../settings-write.js'
import { joinLocationPath } from '../workspace/locations.js'
import { workspaceBackend } from '../workspace/registry.js'
import { hookRecords } from './records.js'
import { clearSessionHookEntries } from './session-hooks.js'

const empty: ParsedHooks = { config: emptyHooksConfig(), warnings: [] }
let globalStore: FileStore<ParsedHooks> | undefined

const getGlobalStore = (): FileStore<ParsedHooks> => {
  globalStore ??= createFileStore(hooksFile(), readHooks, empty)

  return globalStore
}
const remoteReadMaxBytes = 1024 * 1024

type CacheEntry = {
  mtimeMs: number
  size: number
  parsed: ParsedHooks
  issue?: string
  /** When the file was last stat'ed, so a burst of dispatches stats it once. */
  checkedAt: number
}
const cacheCheckIntervalMs = 500
// mtime of -1 marks a file the last check found absent
const absentMtime = -1
const workspaceCache = new Map<string, CacheEntry>()
const remoteWorkspaceCache = new Map<string, CacheEntry>()
/** Roots seen this process, for the settings UI only: execution always uses the session's own roots. */
const seenRoots = new Set<string>()
const untrustedChecks = new Map<string, string[]>()

const normalizeRoot = (root: string) => path.resolve(root)

const normalizeRootFor = (connectionId: ConnectionId, root: string) =>
  isLocalConnectionId(connectionId) ? normalizeRoot(root) : posix.normalize(root)

const rootKey = (connectionId: ConnectionId, root: string) =>
  `${connectionId}\u0000${normalizeRootFor(connectionId, root)}`

const workspaceFiles = (connectionId: ConnectionId, root: string): [string, HookSource][] => [
  [joinLocationPath(connectionId, root, '.agents', 'hooks.json'), 'project'],
  [joinLocationPath(connectionId, root, '.agents', 'hooks.local.json'), 'local'],
]

const readWorkspaceFile = (file: string, source: HookSource): ParsedHooks => {
  const now = Date.now()
  const cached = workspaceCache.get(file)

  if (cached && now - cached.checkedAt < cacheCheckIntervalMs) {
    return cached.parsed
  }

  let stats: ReturnType<typeof statSync>

  try {
    stats = statSync(file)
  } catch {
    workspaceCache.set(file, {
      mtimeMs: absentMtime,
      size: 0,
      parsed: empty,
      checkedAt: now,
    })
    return empty
  }

  if (cached && cached.mtimeMs === stats.mtimeMs && cached.size === stats.size) {
    cached.checkedAt = now
    return cached.parsed
  }

  try {
    const parsed = readHooksAt(file, source)
    workspaceCache.set(file, {
      mtimeMs: stats.mtimeMs,
      size: stats.size,
      parsed,
      checkedAt: now,
    })
    return parsed
  } catch (error) {
    // A broken project file is kept as a warning instead of a silent empty layer
    const issue = messageOf(error)
    const next = workspaceCache.get(file)

    if (next?.issue !== issue) {
      logWarn('hooks', `failed to read ${file}`, error)
    }

    workspaceCache.set(file, {
      mtimeMs: stats.mtimeMs,
      size: stats.size,
      parsed: empty,
      issue,
      checkedAt: now,
    })
    return empty
  }
}

const readRemoteWorkspaceFile = async (
  connectionId: ConnectionId,
  file: string,
  source: HookSource,
): Promise<ParsedHooks> => {
  const key = `${connectionId}\u0000${file}`
  const now = Date.now()
  const cached = remoteWorkspaceCache.get(key)

  if (cached && now - cached.checkedAt < cacheCheckIntervalMs) {
    return cached.parsed
  }

  const backend = workspaceBackend(connectionId)
  let stats

  try {
    stats = await backend.fs.stat({ connectionId, path: file })
  } catch {
    remoteWorkspaceCache.set(key, {
      mtimeMs: absentMtime,
      size: 0,
      parsed: empty,
      checkedAt: now,
    })
    return empty
  }

  if (cached && cached.mtimeMs === stats.mtimeMs && cached.size === stats.size) {
    cached.checkedAt = now
    return cached.parsed
  }

  try {
    const content = await backend.fs.readFile(
      { connectionId, path: file },
      { maxBytes: remoteReadMaxBytes },
    )
    const parsed = parseHooksText(content.toString('utf8'), source)
    remoteWorkspaceCache.set(key, {
      mtimeMs: stats.mtimeMs,
      size: stats.size,
      parsed,
      checkedAt: now,
    })
    return parsed
  } catch (error) {
    const issue = messageOf(error)

    if (cached?.issue !== issue) {
      logWarn('hooks', `failed to read ${file}`, error)
    }

    remoteWorkspaceCache.set(key, {
      mtimeMs: stats.mtimeMs,
      size: stats.size,
      parsed: empty,
      issue,
      checkedAt: now,
    })
    return empty
  }
}

const workspaceWarnings = (): string[] =>
  [...workspaceCache.entries()]
    .flatMap(([file, entry]) => (entry.issue ? [`${file}: ${entry.issue}`] : []))
    .sort()

export const trustedRoots = (): HookTrustedRoot[] => {
  const value = currentSettings()[settingsKeys.hooks.trustedWorkspaces]

  if (!Array.isArray(value)) {
    return []
  }

  const roots: HookTrustedRoot[] = []
  const seen = new Set<string>()

  for (const entry of value) {
    if (
      !isRecord(entry) ||
      typeof entry.connectionId !== 'string' ||
      !entry.connectionId ||
      typeof entry.path !== 'string' ||
      !entry.path.trim()
    ) {
      continue
    }

    const root: HookTrustedRoot = {
      connectionId: entry.connectionId,
      path: normalizeRootFor(entry.connectionId, entry.path),
    }
    const key = rootKey(root.connectionId, root.path)

    if (seen.has(key)) {
      continue
    }

    seen.add(key)
    roots.push(root)
  }

  return roots
}

const trustedKeys = () =>
  new Set(trustedRoots().map((root) => rootKey(root.connectionId, root.path)))

export const isRootTrusted = (connectionId: ConnectionId, path: string): boolean =>
  trustedKeys().has(rootKey(connectionId, path))

export const rememberRoots = (incoming: readonly string[]) => {
  for (const root of incoming) {
    seenRoots.add(normalizeRoot(root))
  }
}

/** Every root this process has touched: what the settings UI lists, never what a dispatch runs. */
const knownRoots = (): string[] => [...seenRoots]

type ConfigSource = { source: HookSource; config: HookConfig }

const workspaceSources = async (
  connectionId: ConnectionId,
  roots: readonly string[],
): Promise<ConfigSource[]> => {
  const trusted = trustedKeys()
  const seen = new Set<string>()
  const targets: { root: string; file: string; source: HookSource }[] = []

  for (const root of roots.map((entry) => normalizeRootFor(connectionId, entry))) {
    const key = `${connectionId}\u0000${root}`

    if (seen.has(key) || !trusted.has(key)) {
      continue
    }

    seen.add(key)

    for (const [file, source] of workspaceFiles(connectionId, root)) {
      targets.push({ root, file, source })
    }
  }

  return Promise.all(
    targets.map(async ({ file, source }) => ({
      source,
      config: isLocalConnectionId(connectionId)
        ? readWorkspaceFile(file, source).config
        : (await readRemoteWorkspaceFile(connectionId, file, source)).config,
    })),
  )
}

const userSource = (): { source: HookSource; config: HookConfig } => ({
  source: 'user',
  config: getGlobalStore().get().value.config,
})

export const groupsFor = async (
  event: keyof HookConfig['hooks'],
  roots: readonly string[],
  connectionId: ConnectionId = localConnectionId,
): Promise<HookMatcherGroup[]> => {
  const sources = await workspaceSources(connectionId, roots)

  return mergeHookSources([userSource(), ...sources]).hooks[event] ?? []
}

const remoteHookLayers = async (): Promise<
  { connectionId: ConnectionId; root: string; source: HookSource; config: HookConfig }[]
> => {
  const roots = new Map<string, { connectionId: ConnectionId; root: string }>()

  for (const entry of trustedRoots()) {
    if (isLocalConnectionId(entry.connectionId)) {
      continue
    }

    const root = normalizeRootFor(entry.connectionId, entry.path)
    const key = rootKey(entry.connectionId, root)

    if (!roots.has(key)) {
      roots.set(key, { connectionId: entry.connectionId, root })
    }
  }

  const files = [...roots.values()].flatMap(({ connectionId, root }) =>
    workspaceFiles(connectionId, root).map(([file, source]) => ({
      connectionId,
      root,
      file,
      source,
    })),
  )
  const parsed = await Promise.all(
    files.map(async (entry) => ({
      ...entry,
      config: (await readRemoteWorkspaceFile(entry.connectionId, entry.file, entry.source)).config,
    })),
  )

  return parsed
    .filter((entry) => Object.keys(entry.config.hooks).length > 0)
    .map(({ connectionId, root, source, config }) => ({ connectionId, root, source, config }))
}

const remoteWorkspaceWarnings = (): string[] =>
  [...remoteWorkspaceCache.entries()]
    .flatMap(([key, entry]) => {
      if (!entry.issue) {
        return []
      }

      const file = key.slice(key.indexOf('\u0000') + 1)

      return [`${file}: ${entry.issue}`]
    })
    .sort()

export const hookState = async (): Promise<FileState<HookState>> => {
  const state = getGlobalStore().get()
  const config = mergeHookSources([
    userSource(),
    ...(await workspaceSources(localConnectionId, knownRoots())),
  ])
  const hooks: HookView[] = []

  for (const [event, groups] of Object.entries(config.hooks) as [
    HookState['hooks'][number]['event'],
    HookMatcherGroup[],
  ][]) {
    for (const group of groups) {
      group.hooks.forEach((handler, handlerIndex) => {
        hooks.push({
          id: group.id,
          source: group.source,
          event,
          ...(group.matcher ? { matcher: group.matcher } : {}),
          handlerIndex,
          handler,
        })
      })
    }
  }

  for (const layer of await remoteHookLayers()) {
    for (const [event, groups] of Object.entries(layer.config.hooks) as [
      HookState['hooks'][number]['event'],
      HookMatcherGroup[],
    ][]) {
      for (const [groupIndex, group] of groups.entries()) {
        const viewId = `remote:${layer.connectionId}:${layer.root}:${event}:${groupIndex}`

        group.hooks.forEach((handler, handlerIndex) => {
          hooks.push({
            id: viewId,
            source: layer.source,
            event,
            ...(group.matcher ? { matcher: group.matcher } : {}),
            handlerIndex,
            handler,
            connectionId: layer.connectionId,
            cwd: layer.root,
          })
        })
      }
    }
  }

  return {
    value: {
      hooks,
      warnings: [...state.value.warnings, ...workspaceWarnings(), ...remoteWorkspaceWarnings()],
      trustedRoots: trustedRoots(),
      records: hookRecords(),
    },
    error: state.error,
  }
}

export const broadcastState = async () => {
  broadcastToWindows(ipcChannels.hooks.changed, await hookState())
}

export const registerStore = () => getGlobalStore().subscribe(() => void broadcastState())

export const reloadUserHooks = () => getGlobalStore().reload()

const setTrustedRoots = (roots: Iterable<HookTrustedRoot>) => {
  writeSettings({
    [settingsKeys.hooks.trustedWorkspaces]: [...roots].map((root) => ({
      connectionId: root.connectionId,
      path: root.path,
    })),
  })
  // Skill frontmatter hooks are registered once per session: trust has to be able to redo that
  untrustedChecks.clear()
  clearSessionHookEntries()
  void broadcastState()
}

export const trustRoot = (root: HookTrustedRoot) => {
  const normalized: HookTrustedRoot = {
    connectionId: root.connectionId,
    path: normalizeRootFor(root.connectionId, root.path),
  }
  const trusted = trustedRoots()
  const keys = new Set(trusted.map((entry) => rootKey(entry.connectionId, entry.path)))

  if (!keys.has(rootKey(normalized.connectionId, normalized.path))) {
    trusted.push(normalized)
  }

  setTrustedRoots(trusted)
}

export const untrustRoot = (root: HookTrustedRoot) => {
  const key = rootKey(root.connectionId, root.path)

  setTrustedRoots(trustedRoots().filter((entry) => rootKey(entry.connectionId, entry.path) !== key))
}

const remoteHasHooks = async (connectionId: ConnectionId, root: string): Promise<boolean> => {
  const backend = workspaceBackend(connectionId)
  const sizes = await Promise.all(
    workspaceFiles(connectionId, root).map(([file]) =>
      backend.fs
        .stat({ connectionId, path: file })
        .then((stats) => stats.size)
        .catch(() => 0),
    ),
  )

  return sizes.some((size) => size > 0)
}

export const untrustedWithHooks = async (
  incoming: readonly string[],
  connectionId: ConnectionId = localConnectionId,
): Promise<string[]> => {
  const normalized = incoming.map((root) => normalizeRootFor(connectionId, root))
  const key = `${connectionId}\u0000${normalized.slice().sort().join('\n')}`
  const cached = untrustedChecks.get(key)

  if (cached) {
    return cached
  }

  const trusted = trustedKeys()
  const candidates = normalized.filter((root) => !trusted.has(`${connectionId}\u0000${root}`))
  let untrusted: string[]

  if (isLocalConnectionId(connectionId)) {
    untrusted = candidates.filter((root) =>
      workspaceFiles(connectionId, root).some(([file]) => {
        try {
          return statSync(file).size > 0
        } catch {
          return false
        }
      }),
    )
  } else {
    const checked = await Promise.all(candidates.map((root) => remoteHasHooks(connectionId, root)))
    untrusted = candidates.filter((_, index) => checked[index])
  }

  untrustedChecks.set(key, untrusted)
  return untrusted
}
