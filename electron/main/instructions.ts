import type { Agent } from '../../shared/agents/profile.js'
import type {
  DiscoveredInstructionFile,
  InstructionChain,
  InstructionFileInfo,
  InstructionTier,
} from '../../shared/settings/instructions.js'
import type { PathSourceEntry } from '../../shared/settings/path-source.js'
import type { SettingsWorkspace } from '../../shared/settings/workspaces.js'
import type { ConnectionId } from '../../shared/workspace/connections.js'
import { estimateTextTokens } from '@earendil-works/pi-ai/utils/estimate'
import { ipcMain } from 'electron'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join, posix, sep } from 'node:path'
import { canonicalPath } from '../../shared/chat/workspace-file.js'
import { nameWorkspaceRoots, type NamedRoot } from '../../shared/chat/workspace-labels.js'
import { mapWithConcurrency } from '../../shared/core/concurrency.js'
import { stripBom } from '../../shared/core/text-format.js'
import { ipcChannels } from '../../shared/ipc/channels.js'
import { workspaceInstructionFile } from '../../shared/settings/instructions.js'
import { settingsKeys } from '../../shared/settings/settings-keys.js'
import {
  parseSettingsWorkspaces,
  settingsWorkspaceRoots,
} from '../../shared/settings/workspaces.js'
import { isLocalConnectionId, localConnectionId } from '../../shared/workspace/connections.js'
import { pickMarkdownSources } from './dialogs.js'
import { emitHookEvent } from './hooks/emit.js'
import { pathSourceEntries } from './path-sources.js'
import { onPromptInputsInvalidated } from './prompt-invalidation.js'
import { currentSettings } from './settings-store.js'
import { writeSettings } from './settings-write.js'
import { normalizeConnectionPath } from './workspace/locations.js'
import {
  isMissingFsError,
  locationOfPathInContainers,
  probeGateSignature,
  readLocationText,
} from './workspace/locations.js'
import { workspaceBackend } from './workspace/registry.js'

/**
 * The enabled files the user added (the machine-wide `~/.agents` one among them) plus each root's chain
 * of context files, discovered like pi does it. All reach the prompt with their path, so the model can
 * cite the file a rule came from.
 */
export type InstructionFile = {
  path: string
  content: string
  scope: 'user' | 'workspace'
  connectionId?: ConnectionId
}

/**
 * One context file per directory, most specific name first — pi's order, so a repo carrying both an
 * override and a plain file gets the one meant to win.
 */
const contextFileCandidates = [
  'AGENTS.override.md',
  'AGENTS.md',
  'AGENTS.MD',
  'CLAUDE.md',
  'CLAUDE.MD',
]

/** A normal entry in the list, so its switch and its remove button mean what they look like. */
const sharedInstructionPath = (home: string) => join(home, '.agents', workspaceInstructionFile)

/**
 * Offered on the first run. Only a missing key counts as "never set up": an empty list is a removal.
 */
const seedDefaultInstructionFile = () => {
  if (currentSettings()[settingsKeys.instructions.files] !== undefined) {
    return
  }

  const path = canonicalPath(sharedInstructionPath(homedir()))

  // A machine that does not keep one gets no row: it would only be noise
  if (!existsSync(path)) {
    return
  }

  writeSettings({ [settingsKeys.instructions.files]: [{ path, enabled: true }] })
}

const readText = (path: string): string | null => {
  try {
    return statSync(path).isFile() ? readFileSync(path, 'utf8') : null
  } catch {
    // A file a row still names may be gone: it is reported as unavailable, never thrown
    return null
  }
}

const contextFileOf = (dir: string): { path: string; content: string } | null => {
  for (const name of contextFileCandidates) {
    const path = join(dir, name)

    if (!existsSync(path)) {
      continue
    }

    try {
      if (!statSync(path).isFile()) {
        continue
      }
    } catch {
      continue
    }

    const content = readText(path)

    if (content !== null) {
      return { path, content: stripBom(content) }
    }
  }

  return null
}

type GitPaths = { repoDir: string; commonGitDir: string }

/**
 * Found by walking up: a linked worktree's `.git` is a file pointing at a git dir that carries
 * `commondir`, an ordinary repo's is the directory itself.
 */
const findGitPaths = (dir: string): GitPaths | null => {
  let current = dir

  while (true) {
    const gitPath = join(current, '.git')

    if (existsSync(gitPath)) {
      try {
        const stat = statSync(gitPath)

        if (stat.isFile()) {
          const content = readFileSync(gitPath, 'utf8').trim()

          if (!content.startsWith('gitdir: ')) {
            return null
          }

          const gitDir = join(current, content.slice(8).trim())

          if (!existsSync(join(gitDir, 'HEAD'))) {
            return null
          }

          const commonDirPath = join(gitDir, 'commondir')

          return {
            repoDir: current,
            commonGitDir: existsSync(commonDirPath)
              ? join(gitDir, readFileSync(commonDirPath, 'utf8').trim())
              : gitDir,
          }
        }

        if (stat.isDirectory()) {
          if (!existsSync(join(gitPath, 'HEAD'))) {
            return null
          }

          return { repoDir: current, commonGitDir: gitPath }
        }
      } catch {
        return null
      }
    }

    const parent = dirname(current)

    if (parent === current) {
      return null
    }

    current = parent
  }
}

/**
 * A worktree that symlinks its AGENTS.md to the main repo's file would get the same rules injected
 * twice. False for an ordinary repo (roots coincide) and for a sibling worktree (no ancestor).
 */
const shadowedContextFile = (root: string): string | undefined => {
  const gitPaths = findGitPaths(root)

  if (!gitPaths) {
    return undefined
  }

  const commonGitDir = canonicalPath(gitPaths.commonGitDir)
  const worktreeRoot = canonicalPath(gitPaths.repoDir)
  const mainRepoRoot = dirname(commonGitDir)

  if (!worktreeRoot.startsWith(`${mainRepoRoot}${sep}`)) {
    return undefined
  }

  if (canonicalPath(join(mainRepoRoot, '.git')) !== commonGitDir) {
    return undefined
  }

  const worktreeFile = contextFileOf(worktreeRoot)

  return worktreeFile ? join(mainRepoRoot, basename(worktreeFile.path)) : undefined
}

type ChainFile = { path: string; content: string; tier: InstructionTier }

/** Walks from `start` to the filesystem root, weakest first; `readAt` supplies a directory's file. */
const walkChain = async (
  start: string,
  parentOf: (dir: string) => string,
  readAt: (dir: string) => Promise<{ path: string; content: string } | null>,
): Promise<ChainFile[]> => {
  const chain: ChainFile[] = []
  let current = start

  for (;;) {
    const file = await readAt(current)

    if (file) {
      chain.unshift({ ...file, tier: current === start ? 'root' : 'ancestor' })
    }

    const parent = parentOf(current)

    if (parent === current) {
      return chain
    }

    current = parent
  }
}

/**
 * One root's chain, weakest first: the topmost ancestor holding a context file down to the root's own,
 * so a later file in the prompt can override the ones before it.
 */
const rootChain = async (root: string): Promise<ChainFile[]> => {
  const shadowed = shadowedContextFile(root)

  return walkChain(root, dirname, async (current) => {
    const file = contextFileOf(current)

    // The directory's real path, not the file's: a symlinked worktree AGENTS.md resolves to the shadowed path
    const isShadowed =
      shadowed !== undefined &&
      file !== null &&
      join(canonicalPath(current), basename(file.path)) === shadowed

    return file && !isShadowed ? { path: file.path, content: file.content } : null
  })
}

const remoteContextFile = async (connectionId: ConnectionId, dir: string) => {
  const backend = workspaceBackend(connectionId)
  let entries

  try {
    entries = await backend.fs.list({ connectionId, path: dir })
  } catch (error) {
    if (isMissingFsError(error)) {
      return null
    }

    throw error
  }

  const files = new Set(entries.filter((entry) => entry.type === 'file').map((entry) => entry.name))

  for (const name of contextFileCandidates) {
    if (!files.has(name)) {
      continue
    }

    const path = posix.join(dir, name)

    try {
      const content = (
        await backend.fs.readFile({ connectionId, path }, { maxBytes: 16 * 1024 * 1024 })
      ).toString('utf8')

      return { path, content: stripBom(content) }
    } catch (error) {
      if (isMissingFsError(error)) {
        continue
      }

      throw error
    }
  }

  return null
}

const remoteRootChain = async (connectionId: ConnectionId, root: string): Promise<ChainFile[]> => {
  const normalizedRoot = posix.normalize(root)
  const dirs: string[] = []
  let current = normalizedRoot

  for (;;) {
    dirs.push(current)
    const parent = posix.dirname(current)

    if (parent === current) {
      break
    }

    current = parent
  }

  const files = await mapWithConcurrency(dirs, 4, (dir) => remoteContextFile(connectionId, dir))

  return files
    .flatMap((file, index) =>
      file
        ? [
            {
              ...file,
              tier: (dirs[index] === normalizedRoot ? 'root' : 'ancestor') as InstructionTier,
            },
          ]
        : [],
    )
    .reverse()
}

const displayNameOf = (connectionId: ConnectionId, path: string) =>
  isLocalConnectionId(connectionId) ? basename(path) : posix.basename(path)

/** The list as stored. A run only pays for the enabled ones, the settings page for all of them. */
const instructionEntries = (): PathSourceEntry[] =>
  pathSourceEntries(settingsKeys.instructions.files)

/**
 * The event fires once per session, not per process; a conversation that ended will not load again.
 */
const announcedInstructions = new Map<string, Set<string>>()

export const forgetInstructionAnnouncements = (sessionId: string) => {
  announcedInstructions.delete(sessionId)
}

/**
 * Deduplicated by real path. Order is the user's list first, then each root's chain weakest to
 * strongest, so a workspace file overrides a global rule by coming later in the prompt.
 */
const collectInstructions = async (roots: readonly NamedRoot[]): Promise<InstructionFile[]> => {
  const files: InstructionFile[] = []
  const seen = new Set<string>()

  const add = (
    file: { path: string; content: string },
    scope: InstructionFile['scope'],
    connectionId: ConnectionId,
  ) => {
    const path = normalizeConnectionPath(connectionId, file.path)

    if (seen.has(path)) {
      return
    }

    seen.add(path)
    files.push({ path, content: file.content, scope, connectionId })
  }

  for (const entry of instructionEntries()) {
    if (entry.enabled) {
      const content = readText(entry.path)

      if (content !== null) {
        add({ path: entry.path, content: stripBom(content) }, 'user', 'local')
      }
    }
  }

  for (const root of roots) {
    if (isLocalConnectionId(root.connectionId)) {
      for (const file of await rootChain(root.path)) {
        add(file, 'workspace', root.connectionId)
      }
    } else {
      for (const file of await remoteRootChain(root.connectionId, root.path)) {
        add(file, 'workspace', root.connectionId)
      }
    }
  }

  return files
}

const announceInstructions = (
  sessionId: string,
  roots: readonly NamedRoot[],
  files: readonly InstructionFile[],
) => {
  const announced = announcedInstructions.get(sessionId) ?? new Set<string>()

  announcedInstructions.set(sessionId, announced)

  for (const file of files) {
    if (announced.has(file.path)) {
      continue
    }

    announced.add(file.path)
    emitHookEvent(
      'InstructionsLoaded',
      {
        hook_event_name: 'InstructionsLoaded',
        load_reason: 'session_start',
        file_path: file.path,
        scope: file.scope,
      },
      {
        sessionId,
        cwd: roots[0]?.path,
        roots: roots.map((root) => root.path),
        rootConnectionId: roots[0]?.connectionId,
      },
    )
  }
}

type InstructionSnapshot = {
  files: InstructionFile[]
  fingerprint: string
  /** What the gate looked at; an equal gate means the files it found are still the answer. */
  signature: string
}

const snapshots = new Map<string, InstructionSnapshot>()

onPromptInputsInvalidated(() => snapshots.clear())

/** A workspace's snapshot is small; the cap keeps a long-lived process from collecting old roots. */
const snapshotCap = 32

const snapshotKeyOf = (roots: readonly NamedRoot[], entries: readonly { path: string }[]) =>
  JSON.stringify([
    roots.map((root) => [root.connectionId ?? '', root.path]),
    entries.map((entry) => entry.path),
  ])

/**
 * What a check stats: local roots are covered by their ancestor directories (a new or removed file
 * moves a directory's mtime) plus every known file; remote roots are covered by probing every
 * candidate path, which costs one round-trip however many ancestors there are.
 */
const gatePathsOf = (
  roots: readonly NamedRoot[],
  entries: readonly { path: string }[],
  files: readonly InstructionFile[],
): Map<ConnectionId, Set<string>> => {
  const byConnection = new Map<ConnectionId, Set<string>>()
  const add = (connectionId: ConnectionId, path: string) => {
    let paths = byConnection.get(connectionId)

    if (!paths) {
      paths = new Set()
      byConnection.set(connectionId, paths)
    }

    paths.add(path)
  }

  for (const entry of entries) {
    add(localConnectionId, entry.path)
  }

  for (const file of files) {
    add(file.connectionId ?? localConnectionId, file.path)
  }

  for (const root of roots) {
    if (isLocalConnectionId(root.connectionId)) {
      let current = root.path

      for (;;) {
        add(root.connectionId, current)

        const parent = dirname(current)

        if (parent === current) {
          break
        }

        current = parent
      }

      continue
    }

    let current = posix.normalize(root.path)

    for (;;) {
      for (const name of contextFileCandidates) {
        add(root.connectionId, posix.join(current, name))
      }

      const parent = posix.dirname(current)

      if (parent === current) {
        break
      }

      current = parent
    }
  }

  return byConnection
}

const instructionsGate = (
  roots: readonly NamedRoot[],
  entries: readonly { path: string }[],
  files: readonly InstructionFile[],
) => probeGateSignature(gatePathsOf(roots, entries, files))

const fingerprintOfFiles = (files: readonly InstructionFile[]) =>
  createHash('sha256').update(JSON.stringify(files)).digest('hex').slice(0, 16)

/**
 * The instruction files plus a fingerprint of them. An unchanged tree costs only the gate probe, never
 * a read or a directory walk.
 */
export const instructionsSnapshot = async (
  roots: readonly NamedRoot[],
  agent?: Agent | null,
  sessionId?: string,
): Promise<{ files: InstructionFile[]; fingerprint: string }> => {
  // `isolated` is the agent's portable mode: the body is the whole instruction set, so nothing from the
  // user's list or a workspace chain reaches the prompt
  if (agent?.profile.instructionScope === 'isolated') {
    return { files: [], fingerprint: fingerprintOfFiles([]) }
  }

  const entries = instructionEntries().filter((entry) => entry.enabled)
  const key = snapshotKeyOf(roots, entries)
  const cached = snapshots.get(key)
  let snapshot: InstructionSnapshot | undefined

  if (cached && (await instructionsGate(roots, entries, cached.files)) === cached.signature) {
    snapshot = cached
  } else {
    const files = await collectInstructions(roots)

    snapshot = {
      files,
      signature: await instructionsGate(roots, entries, files),
      fingerprint: fingerprintOfFiles(files),
    }

    if (snapshots.size >= snapshotCap) {
      snapshots.clear()
    }

    snapshots.set(key, snapshot)
  }

  if (sessionId) {
    announceInstructions(sessionId, roots, snapshot.files)
  }

  return { files: snapshot.files, fingerprint: snapshot.fingerprint }
}

export const instructionFiles = async (
  roots: readonly NamedRoot[],
  agent?: Agent | null,
  sessionId?: string,
): Promise<InstructionFile[]> => (await instructionsSnapshot(roots, agent, sessionId)).files

/**
 * One workspace's chain, weakest first. Dedup mirrors `instructionFiles`, so a file the user listed
 * is not shown twice.
 */
const workspaceChain = async (
  roots: readonly NamedRoot[],
): Promise<DiscoveredInstructionFile[]> => {
  const seen = new Set<string>()
  const rows: DiscoveredInstructionFile[] = []

  for (const root of roots) {
    const chain = isLocalConnectionId(root.connectionId)
      ? await rootChain(root.path)
      : await remoteRootChain(root.connectionId, root.path)

    for (const file of chain) {
      const path = normalizeConnectionPath(root.connectionId, file.path)

      if (seen.has(path)) {
        continue
      }

      seen.add(path)
      rows.push({
        path,
        name: displayNameOf(root.connectionId, path),
        tier: file.tier,
        available: isLocalConnectionId(root.connectionId) ? existsSync(path) : true,
      })
    }
  }

  return rows
}

/**
 * One per saved workspace: which files a conversation there picks up without them being added.
 * Listing all of them keeps the page the same whichever workspace the window was opened from, and a
 * workspace with nothing of its own is left out.
 */
const discoveredInstructionFiles = async (
  workspaces: readonly SettingsWorkspace[],
): Promise<InstructionChain[]> => {
  const chains = await Promise.all(
    workspaces.map(async (workspace) => {
      const files = await workspaceChain(nameWorkspaceRoots(settingsWorkspaceRoots(workspace)))

      return files.length ? [{ workspace: { id: workspace.id, name: workspace.name }, files }] : []
    }),
  )

  return chains.flat()
}

const inspectInstructionFiles = async (paths: readonly string[]): Promise<InstructionFileInfo[]> =>
  Promise.all(
    paths.map(async (path) => {
      const content = await readLocationText(locationOfPathInContainers(path))
      const name = basename(path)

      return {
        path,
        name,
        bytes: content === null ? 0 : Buffer.byteLength(content, 'utf8'),
        tokens: content === null ? 0 : estimateTextTokens(content),
        available: content !== null,
      }
    }),
  )

const pickInstructionFiles = () =>
  pickMarkdownSources({ directories: false, extensions: ['md', 'markdown', 'mdx'] })

export const registerInstructions = () => {
  // Before the window opens, so the settings page lists the file from its first render
  seedDefaultInstructionFile()

  ipcMain.handle(ipcChannels.instructions.pick, () => pickInstructionFiles())
  ipcMain.handle(ipcChannels.instructions.inspect, (_event, paths: unknown) =>
    inspectInstructionFiles(
      Array.isArray(paths)
        ? paths.filter((entry): entry is string => typeof entry === 'string')
        : [],
    ),
  )

  ipcMain.handle(ipcChannels.instructions.discovered, (_event, workspaces: unknown) =>
    discoveredInstructionFiles(parseSettingsWorkspaces(workspaces)),
  )
}
