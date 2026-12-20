import type { NamedRoot } from '../../shared/chat/workspace-labels.js'
import type {
  GitChangeStatus,
  GitDiscardResult,
  GitFileChange,
  GitFileRequest,
  GitFileText,
  GitProjectChanges,
  GitUnstaged,
  GitUnstagedFile,
  GitUnstagedProject,
  GitWorkspaceChanges,
} from '../../shared/git/changes.js'
import type { WorkspaceLocation } from '../../shared/workspace/connections.js'
import { ipcMain } from 'electron'
import { posix, resolve } from 'node:path'
import { readChatContainer } from '../../shared/chat/chat-store.js'
import { namedRootsOrHome } from '../../shared/chat/workspace-roots.js'
import { isRecord, messageOf } from '../../shared/core/guards.js'
import { ipcChannels } from '../../shared/ipc/channels.js'
import { isLocalConnectionId } from '../../shared/workspace/connections.js'
import { defaultWorkspacePath } from './default-workspace.js'
import { isInside } from './tools/paths.js'
import { locationOfPathInContainers } from './workspace/locations.js'
import { RemoteError } from './workspace/protocol.js'
import { workspaceBackend } from './workspace/registry.js'

/** Files listed across the workspace; a build folder that slipped past .gitignore must not stall it. */
const MAX_FILES = 500

/** A file handed to the diff view; past this an editor is not the right way to look at it anyway. */
const MAX_FILE_BYTES = 512 * 1024

const MAX_TEXT_BYTES = 256 * 1024

/** A cold `git status` on a large repository is slow, but a hung one must not hold the panel forever. */
const GIT_TIMEOUT_MS = 20_000

type Count = { added: number; removed: number; binary: boolean }

/**
 * `--no-optional-locks` keeps the panel's polling from writing the index, and `core.quotepath=false`
 * leaves a CJK path spelled as itself instead of an octal escape.
 */
const missingProgram = (message: string) => {
  const error = new Error(message) as NodeJS.ErrnoException
  error.code = 'ENOENT'
  return error
}

const git = async (root: NamedRoot, args: string[]) => {
  let result

  try {
    result = await workspaceBackend(root.connectionId).exec.capture(root.connectionId, {
      cwd: root.path,
      mode: 'argv',
      program: 'git',
      args: ['--no-optional-locks', '-c', 'core.quotepath=false', ...args],
      timeoutMs: GIT_TIMEOUT_MS,
      maxBuffer: 32 * 1024 * 1024,
    })
  } catch (error) {
    if (error instanceof RemoteError && error.code === 'not_found') {
      throw missingProgram(error.message)
    }

    throw error
  }

  if (result.exitCode !== 0) {
    const stderr = result.stderr.toString('utf8').trim()
    throw new Error(stderr || `git exited with code ${result.exitCode ?? 'unknown'}`)
  }

  return result.stdout.toString('utf8')
}

/** The two-column prefixes `git status` uses for an unmerged path, plus the same-side add/delete pair. */
const isConflict = (xy: string) => xy.includes('U') || xy === 'AA' || xy === 'DD'

const statusOf = (xy: string): GitChangeStatus | null => {
  if (xy === '!!') {
    return null
  }

  if (xy === '??') {
    return 'added'
  }

  if (xy.startsWith('R') || xy.startsWith('C')) {
    return 'renamed'
  }

  if (xy.includes('A')) {
    return 'added'
  }

  return xy.includes('D') ? 'deleted' : 'modified'
}

/**
 * `XY path` records, NUL terminated. A rename owns two fields — destination then source — so the fields
 * cannot be read one by one.
 */
const readStatus = (stdout: string) => {
  const fields = stdout.split('\0')
  const entries: {
    path: string
    from: string | null
    status: GitChangeStatus
    conflict: boolean
  }[] = []

  for (let index = 0; index < fields.length; index++) {
    const entry = fields[index]

    if (entry.length < 4) {
      continue
    }

    const xy = entry.slice(0, 2)
    const status = statusOf(xy)
    const path = entry.slice(3)

    if (!status || !path) {
      continue
    }

    const from = status === 'renamed' ? fields[++index] || null : null

    entries.push({ path, from, status, conflict: isConflict(xy) })
  }

  return entries
}

/** `added\tremoved\tpath`, `-` for a binary file; a rename leaves the path empty and carries both after. */
const readNumstat = (stdout: string) => {
  const parts = stdout.split('\0')
  const counts = new Map<string, Count>()

  for (let index = 0; index < parts.length; index++) {
    const entry = parts[index]
    const first = entry.indexOf('\t')
    const second = entry.indexOf('\t', first + 1)

    if (first < 0 || second < 0) {
      continue
    }

    const added = entry.slice(0, first)
    const removed = entry.slice(first + 1, second)
    let path = entry.slice(second + 1)

    if (!path) {
      path = parts[index + 2] ?? ''
      index += 2
    }

    if (!path) {
      continue
    }

    const binary = added === '-' || removed === '-'

    counts.set(path, {
      added: binary ? 0 : Number(added),
      removed: binary ? 0 : Number(removed),
      binary,
    })
  }

  return counts
}

const isMissing = (error: unknown) =>
  error instanceof RemoteError
    ? ['not_found', 'not_dir', 'is_dir', 'permission'].includes(error.code)
    : false

const statOf = async (root: NamedRoot, path: string) => {
  try {
    const info = await workspaceBackend(root.connectionId).fs.stat({
      connectionId: root.connectionId,
      path,
    })

    return info.type === 'file' ? info : undefined
  } catch (error) {
    if (isMissing(error)) {
      return undefined
    }

    if (error instanceof RemoteError) {
      throw error
    }

    return undefined
  }
}

const readIfSmall = async (root: NamedRoot, path: string, limit: number) => {
  try {
    const info = await workspaceBackend(root.connectionId).fs.stat({
      connectionId: root.connectionId,
      path,
    })

    if (info.type !== 'file' || info.size > limit) {
      return undefined
    }

    return await workspaceBackend(root.connectionId).fs.readFile(
      { connectionId: root.connectionId, path },
      { maxBytes: limit },
    )
  } catch (error) {
    if (isMissing(error)) {
      return undefined
    }

    if (error instanceof RemoteError) {
      throw error
    }

    return undefined
  }
}

const countOnDisk = async (root: NamedRoot, path: string): Promise<Count> => {
  const content = await readIfSmall(root, path, MAX_TEXT_BYTES)

  if (!content) {
    return { added: 0, removed: 0, binary: false }
  }

  if (content.includes(0)) {
    return { added: 0, removed: 0, binary: true }
  }

  const text = content.toString('utf8')
  const lines = text ? text.split('\n').length : 0

  return {
    added: lines - (text.endsWith('\n') ? 1 : 0),
    removed: 0,
    binary: false,
  }
}

const numstatOf = async (root: NamedRoot) => {
  try {
    return readNumstat(await git(root, ['diff', '--numstat', '-z', '--no-color', 'HEAD']))
  } catch (error) {
    if (error instanceof RemoteError) {
      throw error
    }

    // A repository without a commit has no HEAD; the index is all the first commit will hold
    try {
      return readNumstat(await git(root, ['diff', '--numstat', '-z', '--no-color', '--cached']))
    } catch (cachedError) {
      if (cachedError instanceof RemoteError) {
        throw cachedError
      }

      return new Map<string, Count>()
    }
  }
}

const rootExists = async (root: NamedRoot): Promise<boolean> => {
  try {
    const info = await workspaceBackend(root.connectionId).fs.stat({
      connectionId: root.connectionId,
      path: root.path,
    })

    return info.type === 'dir'
  } catch (error) {
    if (isMissing(error)) {
      return false
    }

    if (error instanceof RemoteError) {
      throw error
    }

    return false
  }
}

const resolveInside = (root: NamedRoot, relative: string) =>
  isLocalConnectionId(root.connectionId)
    ? resolve(root.path, relative)
    : posix.resolve(root.path, relative)

const isInsideOf = (root: NamedRoot, target: string) => {
  if (isLocalConnectionId(root.connectionId)) {
    return isInside(root.path, target)
  }

  const rest = posix.relative(root.path, target)

  return rest === '' || (rest !== '..' && !rest.startsWith('../') && !posix.isAbsolute(rest))
}

const projectOf = async (
  root: NamedRoot,
  limit: number,
): Promise<{ project: GitProjectChanges; truncated: boolean }> => {
  const base = { label: root.label, path: root.path }

  if (!(await rootExists(root))) {
    return { project: { ...base, state: 'missing', files: [] }, truncated: false }
  }

  try {
    const [status, counts] = await Promise.all([
      git(root, ['status', '--porcelain=v1', '-z', '--untracked-files=all']),
      numstatOf(root),
    ])
    const sorted = readStatus(status).sort((left, right) => {
      if (left.path === right.path) {
        return 0
      }

      return left.path < right.path ? -1 : 1
    })
    const truncated = sorted.length > limit
    const capped = truncated ? sorted.slice(0, limit) : sorted
    const files: GitFileChange[] = await Promise.all(
      capped.map(async ({ path, from, status: change, conflict }) => ({
        path,
        from,
        status: change,
        conflict,
        ...(counts.get(path) ??
          (change === 'added'
            ? await countOnDisk(root, resolveInside(root, path))
            : { added: 0, removed: 0, binary: false })),
      })),
    )

    return { project: { ...base, state: 'ok', files }, truncated }
  } catch (error) {
    if (error instanceof RemoteError) {
      throw error
    }

    const code = (error as NodeJS.ErrnoException).code

    return {
      project: { ...base, state: code === 'ENOENT' ? 'noGit' : 'notRepository', files: [] },
      truncated: false,
    }
  }
}

const rootsOf = (containerId: string): NamedRoot[] => {
  const container = readChatContainer(containerId)
  const named = namedRootsOrHome(container?.roots ?? [], defaultWorkspacePath())
  const roots: NamedRoot[] = []

  for (const root of named) {
    if (
      !roots.some(
        (seen) =>
          seen.connectionId === root.connectionId &&
          (isLocalConnectionId(seen.connectionId)
            ? isInside(seen.path, root.path)
            : isInsideOf(seen, root.path)),
      )
    ) {
      roots.push(root)
    }
  }

  return roots
}

export const changesOf = async (containerId: string): Promise<GitWorkspaceChanges> => {
  const roots = rootsOf(containerId)
  const results = await Promise.all(roots.map((root) => projectOf(root, MAX_FILES)))
  const projects: GitProjectChanges[] = []
  let budget = MAX_FILES
  let truncated = false

  for (const result of results) {
    if (result.truncated) {
      truncated = true
    }

    const project = result.project

    if (project.files.length > budget) {
      project.files = project.files.slice(0, budget)
      truncated = true
    }

    budget -= project.files.length
    projects.push(project)
  }

  return { projects, truncated }
}

/**
 * The worktree against the index, per root: exactly what "discard unstaged changes" would drop. A
 * root that is missing or not a repository says so instead of hiding the rest of the workspace.
 */
export const unstagedOf = async (containerId: string): Promise<GitUnstaged> => {
  const projects: GitUnstagedProject[] = []
  let files = 0

  for (const root of rootsOf(containerId)) {
    const base = { label: root.label, path: root.path }

    if (!(await rootExists(root))) {
      projects.push({ ...base, state: 'missing', files: [] })

      continue
    }

    try {
      // `--relative` (with the pathspec) keeps the list to this folder and to the same subtree the
      // restore will touch: a workspace that is a folder inside a larger repository leaves the rest
      // of that repository alone
      const counts = readNumstat(
        await git(root, ['diff', '--numstat', '-z', '--no-color', '--relative', '--', '.']),
      )
      const changes: GitUnstagedFile[] = [...counts].map(([path, count]) => ({ path, ...count }))

      files += changes.length
      projects.push({ ...base, state: 'ok', files: changes })
    } catch (error) {
      if (error instanceof RemoteError) {
        throw error
      }

      const code = (error as NodeJS.ErrnoException).code

      projects.push({ ...base, state: code === 'ENOENT' ? 'noGit' : 'notRepository', files: [] })
    }
  }

  return { projects, files }
}

/**
 * Drops every unstaged change in the container's roots. The restore reads the index, so staged work
 * and untracked files survive; a root that fails says so instead of failing the whole command.
 */
export const discardUnstagedOf = async (containerId: string): Promise<GitDiscardResult> => {
  const { projects, files } = await unstagedOf(containerId)
  const restorable = new Set(
    projects.filter((project) => project.state === 'ok').map((project) => project.path),
  )
  const failures: { path: string; reason: string }[] = []

  for (const root of rootsOf(containerId)) {
    if (!restorable.has(root.path)) {
      continue
    }

    try {
      await git(root, ['restore', '--worktree', '--', '.'])
    } catch (error) {
      failures.push({ path: root.path, reason: messageOf(error) })
    }
  }

  return { files, failures }
}

const showAtHead = async (root: NamedRoot, path: string) => {
  try {
    return await git(root, ['show', `HEAD:${path}`])
  } catch (error) {
    if (error instanceof RemoteError) {
      throw error
    }

    // An added or untracked file has no entry there, and an unborn branch has no HEAD at all
    return ''
  }
}

/**
 * The worktree may hold CRLF where the blob holds LF — `core.autocrlf` is what would make that
 * legal — and an unnormalized pair marks every line as changed.
 */
const normalize = (text: string) => text.replace(/\r\n/g, '\n')

/**
 * Both sides of one file, named by the list entry so a rename reads the old path out of HEAD. A
 * conflict is not a special case: the worktree side already holds the markers.
 */
const projectRootOf = (location: WorkspaceLocation): NamedRoot => ({
  label: '',
  connectionId: location.connectionId,
  path: isLocalConnectionId(location.connectionId)
    ? resolve(location.path)
    : posix.normalize(location.path),
})

export const fileOf = async (project: string, change: GitFileRequest): Promise<GitFileText> => {
  const root = projectRootOf(locationOfPathInContainers(project))
  const target = resolveInside(root, change.path)

  if (!isInsideOf(root, target)) {
    return { ok: false, reason: 'missing' }
  }

  try {
    const info = await statOf(root, target)

    if (info && info.size > MAX_FILE_BYTES) {
      return { ok: false, reason: 'tooLarge' }
    }

    const original =
      change.status === 'added' ? '' : await showAtHead(root, change.from ?? change.path)

    if (Buffer.byteLength(original, 'utf8') > MAX_FILE_BYTES) {
      return { ok: false, reason: 'tooLarge' }
    }

    let bytes: Buffer | undefined

    if (change.status !== 'deleted' && info) {
      try {
        bytes = await workspaceBackend(root.connectionId).fs.readFile(
          { connectionId: root.connectionId, path: target },
          { maxBytes: MAX_FILE_BYTES },
        )
      } catch (error) {
        if (!isMissing(error)) {
          throw error
        }
      }
    }

    if (!bytes && !original) {
      return { ok: false, reason: 'missing' }
    }

    const binary = original.includes('\u0000') || (bytes?.includes(0) ?? false)

    return binary
      ? { ok: true, original: '', current: '', binary: true }
      : {
          ok: true,
          original: normalize(original),
          current: normalize(bytes?.toString('utf8') ?? ''),
          binary: false,
        }
  } catch (error) {
    if (error instanceof RemoteError && !isMissing(error)) {
      return { ok: false, reason: 'unreadable' }
    }

    throw error
  }
}

const statusValues: readonly GitChangeStatus[] = ['added', 'modified', 'deleted', 'renamed']

const isChangeRequest = (value: unknown): value is GitFileRequest => {
  if (!isRecord(value)) {
    return false
  }

  const { path, from, status } = value

  return (
    typeof path === 'string' &&
    path !== '' &&
    (from === null || typeof from === 'string') &&
    statusValues.includes(status as GitChangeStatus)
  )
}

export const registerGitDiff = () => {
  ipcMain.handle(ipcChannels.git.changes, (_event, containerId: unknown) =>
    typeof containerId === 'string' && containerId
      ? changesOf(containerId)
      : Promise.resolve<GitWorkspaceChanges>({ projects: [], truncated: false }),
  )

  ipcMain.handle(ipcChannels.git.file, (_event, project: unknown, change: unknown) =>
    typeof project === 'string' && project && isChangeRequest(change)
      ? fileOf(project, change)
      : Promise.resolve<GitFileText>({ ok: false, reason: 'missing' }),
  )

  ipcMain.handle(ipcChannels.git.unstaged, (_event, containerId: unknown) =>
    typeof containerId === 'string' && containerId
      ? unstagedOf(containerId)
      : Promise.resolve<GitUnstaged>({ projects: [], files: 0 }),
  )

  ipcMain.handle(ipcChannels.git.discardUnstaged, (_event, containerId: unknown) =>
    typeof containerId === 'string' && containerId
      ? discardUnstagedOf(containerId)
      : Promise.resolve<GitDiscardResult>({ files: 0, failures: [] }),
  )
}
