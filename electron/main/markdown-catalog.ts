import type { NamedRoot } from '../../shared/chat/workspace-labels.js'
import type { SettingsWorkspace } from '../../shared/settings/workspaces.js'
import type { ConnectionId, WorkspaceLocation } from '../../shared/workspace/connections.js'
import { shell } from 'electron'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, statSync } from 'node:fs'
import { readdir, readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, posix, sep } from 'node:path'
import { canonicalPath } from '../../shared/chat/workspace-file.js'
import { AppError } from '../../shared/core/app-error.js'
import { isRecord, messageOf } from '../../shared/core/guards.js'
import {
  parseSettingsWorkspaces,
  settingsWorkspaceLocations,
} from '../../shared/settings/workspaces.js'
import { writeTextAtomically } from '../../shared/storage/json-file.js'
import { isLocalConnectionId, localConnectionId } from '../../shared/workspace/connections.js'
import { onPromptInputsInvalidated } from './prompt-invalidation.js'
import { sourceChain, workspaceSources } from './source-chain.js'
import { isInside } from './tools/paths.js'
import {
  joinLocationPath,
  locationOfPathInContainers,
  normalizeConnectionPath,
  normalizeLocationPath,
  probeGateSignature,
  readLocationText,
  statLocation,
} from './workspace/locations.js'
import { RemoteError } from './workspace/protocol.js'
import { workspaceBackend } from './workspace/registry.js'
import { revealPathOf, revealPathOfLocation } from './workspace/reveal.js'

type CatalogSource = 'workspace' | 'global' | 'builtin'
type CatalogWorkspace = { id: string; name: string } | null

type CatalogRow<T extends { id: string }> = T & {
  path: string
  source: CatalogSource
  workspace: CatalogWorkspace
  writable: boolean
  canReveal: boolean
  shadowedBy?: string
  error?: string
}

type MarkdownCatalogConfig<T extends { id: string }> = {
  /** Singular noun used in error messages, e.g. `agent` or `squad`. */
  kind: string
  article: 'an' | 'a'
  subdir: string
  defaultName: string
  builtinDir: () => string
  isValidId: (value: unknown) => value is string
  parseDocument: (text: string, path: string) => { entity: T; extra: Record<string, unknown> }
  parseInput: (value: unknown, path: string) => T
  serializeDocument: (entity: T, extra?: Record<string, unknown>) => string
  fallbackEntity: (path: string) => T
  workspaceMissingError: string
  /** A row that stays listed (for settings) but is not active for conversations. */
  disabled?: (row: CatalogRow<T>) => boolean
}

const maxCatalogFileBytes = 4 * 1024 * 1024

export const createMarkdownCatalog = <T extends { id: string }>(
  config: MarkdownCatalogConfig<T>,
) => {
  const { kind, article, subdir } = config
  const label = `${article} ${kind}`
  const pathRequiredMessage = `${article === 'an' ? 'An' : 'A'} ${kind} file path is required.`
  const globalDir = () => join(homedir(), '.agents', subdir)
  const dirOf = (root: WorkspaceLocation) =>
    joinLocationPath(root.connectionId ?? localConnectionId, root.path, '.agents', subdir)

  const cache = new Map<
    string,
    { gate: string; gatePaths: Map<ConnectionId, Set<string>>; rows: CatalogRow<T>[] }
  >()
  const cacheCap = 32

  onPromptInputsInvalidated(() => cache.clear())

  const textOf = async (connectionId: ConnectionId, path: string): Promise<string> => {
    if (isLocalConnectionId(connectionId)) {
      return readFile(path, 'utf8')
    }

    const content = await readLocationText(
      { connectionId, path },
      { maxBytes: maxCatalogFileBytes },
    )

    if (content === null) {
      throw new Error(`${path} could not be read.`)
    }

    return content
  }

  const readRow = async (
    path: string,
    source: CatalogSource,
    workspace: CatalogWorkspace,
    writable: boolean,
    connectionId: ConnectionId = localConnectionId,
  ): Promise<CatalogRow<T>> => {
    const canReveal = source !== 'builtin' && revealPathOfLocation({ connectionId, path }) !== null
    const identity = { path, source, workspace, writable, canReveal }

    try {
      const text = await textOf(connectionId, path)

      return { ...config.parseDocument(text, path).entity, ...identity }
    } catch (error) {
      return { ...config.fallbackEntity(path), ...identity, error: messageOf(error) }
    }
  }

  const markdownFilesAt = async (connectionId: ConnectionId, dir: string): Promise<string[]> => {
    if (isLocalConnectionId(connectionId)) {
      try {
        const entries = await readdir(dir, { withFileTypes: true })

        return entries
          .filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith('.md'))
          .map((entry) => join(dir, entry.name))
      } catch {
        return []
      }
    }

    try {
      const entries = await workspaceBackend(connectionId).fs.list({ connectionId, path: dir })

      return entries
        .filter((entry) => entry.type === 'file' && entry.name.toLowerCase().endsWith('.md'))
        .map((entry) => posix.join(dir, entry.name))
    } catch {
      return []
    }
  }

  const rowsIn = async (
    dir: string,
    source: CatalogSource,
    workspace: CatalogWorkspace,
    writable: boolean,
    connectionId: ConnectionId,
  ): Promise<CatalogRow<T>[]> => {
    const files = await markdownFilesAt(connectionId, dir)

    return Promise.all(
      files.map((file) => readRow(file, source, workspace, writable, connectionId)),
    )
  }

  const listFor = async (workspaces: readonly SettingsWorkspace[]): Promise<CatalogRow<T>[]> => {
    const sources = sourceChain({
      winner: 'first',
      local: workspaceSources(workspaces, dirOf),
      globalDir: globalDir(),
      builtinDir: config.builtinDir(),
    })
    const key = JSON.stringify(
      sources.map((source) => [
        source.connectionId ?? '',
        source.path,
        source.layer,
        source.workspace?.id ?? '',
      ]),
    )
    const cached = cache.get(key)

    if (cached && (await probeGateSignature(cached.gatePaths)) === cached.gate) {
      return cached.rows
    }

    const gatePaths = new Map<ConnectionId, Set<string>>()
    const addGate = (connectionId: ConnectionId, path: string) => {
      let paths = gatePaths.get(connectionId)

      if (!paths) {
        paths = new Set()
        gatePaths.set(connectionId, paths)
      }

      paths.add(normalizeConnectionPath(connectionId, path))
    }

    const lists = await Promise.all(
      sources.map(async (source) => {
        if (source.layer === 'imported') {
          return [] as CatalogRow<T>[]
        }

        const connectionId = source.connectionId ?? localConnectionId
        addGate(connectionId, source.path)
        const found = await rowsIn(
          source.path,
          source.layer,
          source.workspace ?? null,
          source.layer !== 'builtin',
          connectionId,
        )

        for (const row of found) {
          addGate(connectionId, row.path)
        }

        return found
      }),
    )
    const winners = new Map<string, string>()
    const rows = lists.flat().map((row) => {
      const winner = winners.get(row.id)

      if (winner) {
        return { ...row, shadowedBy: winner }
      }

      winners.set(row.id, row.path)

      return row
    })

    if (cache.size >= cacheCap) {
      cache.clear()
    }

    cache.set(key, { gate: await probeGateSignature(gatePaths), gatePaths, rows })

    return rows
  }

  const activeForRoots = async (roots: readonly NamedRoot[]): Promise<CatalogRow<T>[]> => {
    const workspaces = roots.map((root) => ({
      id: `${root.connectionId}:${root.path}`,
      name: root.path,
      roots: [root.path],
      locations: [{ connectionId: root.connectionId, path: root.path }],
    }))

    return (await listFor(workspaces)).filter(
      (entry) => !entry.error && !entry.shadowedBy && !config.disabled?.(entry),
    )
  }

  const findForRoots = async (
    roots: readonly NamedRoot[],
    id: string | null | undefined,
  ): Promise<CatalogRow<T> | null> => {
    if (!id) {
      return null
    }

    return (await activeForRoots(roots)).find((entry) => entry.id === id) ?? null
  }

  const ensureWritable = (path: string): WorkspaceLocation => {
    if (!path.toLowerCase().endsWith('.md')) {
      throw new Error(`${path} is not ${label} file this app may write.`)
    }

    const location = locationOfPathInContainers(path)

    if (!isLocalConnectionId(location.connectionId)) {
      const normalized = posix.normalize(path)

      if (!normalized.includes(`/.agents/${subdir}/`)) {
        throw new Error(`${path} is not ${label} file this app may write.`)
      }

      return { connectionId: location.connectionId, path: normalized }
    }

    const target = canonicalPath(path)
    const base = canonicalPath(globalDir())
    const allowed =
      target === base ||
      target.startsWith(`${base}${sep}`) ||
      target.includes(`${sep}.agents${sep}${subdir}${sep}`)

    if (!allowed) {
      throw new Error(`${path} is not ${label} file this app may write.`)
    }

    return { connectionId: localConnectionId, path: target }
  }

  const sourceOf = (location: WorkspaceLocation): CatalogSource => {
    if (!isLocalConnectionId(location.connectionId)) {
      return 'workspace'
    }

    return isInside(globalDir(), location.path) ? 'global' : 'workspace'
  }

  const rowForPath = (
    path: string,
    connectionId: ConnectionId = localConnectionId,
    source: CatalogSource = sourceOf({ connectionId, path }),
    workspace: CatalogWorkspace = null,
  ): Promise<CatalogRow<T>> => readRow(path, source, workspace, true, connectionId)

  const createDirOf = async (
    workspace: SettingsWorkspace | null,
  ): Promise<{
    dir: string
    connectionId: ConnectionId
    workspace: CatalogWorkspace
  }> => {
    if (!workspace) {
      return { dir: globalDir(), connectionId: localConnectionId, workspace: null }
    }

    for (const root of settingsWorkspaceLocations(workspace)) {
      if (isLocalConnectionId(root.connectionId)) {
        const target = canonicalPath(root.path)

        if (statSync(target, { throwIfNoEntry: false })?.isDirectory()) {
          return {
            dir: dirOf({ connectionId: localConnectionId, path: target }),
            connectionId: localConnectionId,
            workspace: { id: workspace.id, name: workspace.name },
          }
        }

        continue
      }

      const location = { connectionId: root.connectionId, path: posix.normalize(root.path) }
      const info = await statLocation(location)

      if (info?.type === 'dir') {
        return {
          dir: dirOf(location),
          connectionId: location.connectionId,
          workspace: { id: workspace.id, name: workspace.name },
        }
      }
    }

    throw new AppError(config.workspaceMissingError)
  }

  const uniquePath = (name: string, dir: string, connectionId: ConnectionId) => {
    const id = randomUUID()
    const stem =
      name
        .toLowerCase()
        .replace(/[^a-z0-9_-]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 40) || kind

    return joinLocationPath(connectionId, dir, `${stem}-${id.slice(0, 8)}.md`)
  }

  const save = async (path: string, value: unknown): Promise<CatalogRow<T>> => {
    const location = ensureWritable(path)
    const target = normalizeLocationPath(location)
    const entity = config.parseInput(value, target)
    const existing = await readLocationText(location, { maxBytes: maxCatalogFileBytes })
    const extra = existing ? config.parseDocument(existing, target).extra : {}
    const text = config.serializeDocument(entity, extra)

    if (isLocalConnectionId(location.connectionId)) {
      writeTextAtomically(target, text)
    } else {
      await workspaceBackend(location.connectionId).fs.writeFile(
        location,
        Buffer.from(text, 'utf8'),
        { preserveMode: true },
      )
    }

    cache.clear()

    return rowForPath(target, location.connectionId)
  }

  const create = async (value: unknown, target: unknown): Promise<CatalogRow<T>> => {
    const isGlobal = target === null || target === undefined
    const workspace = isGlobal ? null : (parseSettingsWorkspaces([target])[0] ?? null)

    if (!isGlobal && !workspace) {
      throw new AppError(config.workspaceMissingError)
    }

    const { dir, connectionId, workspace: owner } = await createDirOf(workspace)
    const name =
      isRecord(value) && typeof value.name === 'string' && value.name.trim()
        ? value.name.trim().slice(0, 120)
        : config.defaultName
    const path = uniquePath(name, dir, connectionId)
    const entity = config.parseInput(value, path)
    const id = isRecord(value) && config.isValidId(value.id) ? value.id : randomUUID()
    const text = config.serializeDocument({ ...entity, id })
    const location = { connectionId, path }

    if (isLocalConnectionId(connectionId)) {
      mkdirSync(dir, { recursive: true })
      writeTextAtomically(path, text)
    } else {
      await workspaceBackend(connectionId).fs.mkdir(location, { recursive: true })
      await workspaceBackend(connectionId).fs.writeFile(location, Buffer.from(text, 'utf8'), {
        createMode: 0o644,
        preserveMode: false,
      })
    }

    cache.clear()

    return rowForPath(path, connectionId, owner ? 'workspace' : 'global', owner)
  }

  const remove = async (path: string) => {
    const location = ensureWritable(path)

    if (isLocalConnectionId(location.connectionId)) {
      const target = canonicalPath(location.path)

      if (existsSync(target) && statSync(target).isFile()) {
        await shell.trashItem(target)
        cache.clear()
      }

      return
    }

    try {
      await workspaceBackend(location.connectionId).fs.remove(location, { recursive: false })
    } catch (error) {
      if (!(error instanceof RemoteError && error.code === 'not_found')) {
        throw error
      }
    }

    cache.clear()
  }

  const open = (path: unknown) => {
    if (typeof path === 'string' && path) {
      const target = revealPathOf(path)

      if (target) {
        void shell.openPath(target)
      }
    }
  }

  return {
    activeForRoots,
    findForRoots,
    list: (workspaces: unknown) => listFor(parseSettingsWorkspaces(workspaces)),
    save: async (path: unknown, value: unknown) => {
      if (typeof path !== 'string' || !path) {
        throw new Error(pathRequiredMessage)
      }

      return save(path, value)
    },
    create,
    remove: async (path: unknown) => {
      if (typeof path !== 'string' || !path) {
        throw new Error(pathRequiredMessage)
      }

      await remove(path)
    },
    open,
  }
}
