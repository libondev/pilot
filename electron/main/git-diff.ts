import type { NamedRoot } from '../../shared/chat/workspace-roots.js'
import type {
  GitChangeStatus,
  GitFileChange,
  GitFileRequest,
  GitFileText,
  GitProjectChanges,
  GitWorkspaceChanges,
} from '../../shared/git/changes.js'
import { ipcMain } from 'electron'
import { execFile } from 'node:child_process'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { resolve, sep } from 'node:path'
import { promisify } from 'node:util'
import { listChatContainers } from '../../shared/chat/chat-store.js'
import { namedRootsOrHome } from '../../shared/chat/workspace-roots.js'
import { isRecord } from '../../shared/core/guards.js'
import { ipcChannels } from '../../shared/ipc/channels.js'
import { defaultWorkspacePath } from './default-workspace.js'

const run = promisify(execFile)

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
 * is what leaves a CJK path spelled as itself instead of as an octal escape.
 */
const git = async (cwd: string, args: string[]) => {
  const { stdout } = await run(
    'git',
    ['--no-optional-locks', '-c', 'core.quotepath=false', ...args],
    {
      cwd,
      timeout: GIT_TIMEOUT_MS,
      maxBuffer: 32 * 1024 * 1024,
      windowsHide: true,
    },
  )

  return stdout
}

const isInside = (path: string, parent: string) =>
  path === parent || path.startsWith(parent.endsWith(sep) ? parent : `${parent}${sep}`)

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
 * `XY path` records, NUL terminated. A rename owns two fields — the destination first, then the
 * source — so the fields cannot be read one by one.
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

/**
 * `added\tremoved\tpath`, `-` instead of a number for a binary file. A rename leaves the path
 * empty and carries the source and the destination after it, in that order.
 */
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

const statOf = (path: string) => {
  try {
    const info = statSync(path)

    return info.isFile() ? info : undefined
  } catch {
    return undefined
  }
}

const readIfSmall = (path: string, limit: number) => {
  try {
    const info = statSync(path)

    return info.isFile() && info.size <= limit ? readFileSync(path) : undefined
  } catch {
    return undefined
  }
}

/** An untracked file never went through git, so its counts come from the file on disk. */
const countOnDisk = (path: string): Count => {
  const content = readIfSmall(path, MAX_TEXT_BYTES)

  if (!content) {
    return { added: 0, removed: 0, binary: false }
  }

  if (content.includes(0)) {
    return { added: 0, removed: 0, binary: true }
  }

  const text = content.toString('utf8')

  return {
    added: text ? text.split('\n').length - (text.endsWith('\n') ? 1 : 0) : 0,
    removed: 0,
    binary: false,
  }
}

const numstatOf = async (cwd: string) => {
  try {
    return readNumstat(await git(cwd, ['diff', '--numstat', '-z', '--no-color', 'HEAD']))
  } catch {
    // A repository without a commit has no HEAD; the index is all the first commit will hold
    try {
      return readNumstat(await git(cwd, ['diff', '--numstat', '-z', '--no-color', '--cached']))
    } catch {
      return new Map<string, Count>()
    }
  }
}

const projectOf = async (root: NamedRoot): Promise<GitProjectChanges> => {
  const base = { label: root.label, path: root.path }

  if (!existsSync(root.path)) {
    return { ...base, state: 'missing', files: [] }
  }

  try {
    const status = await git(root.path, ['status', '--porcelain=v1', '-z', '--untracked-files=all'])
    const counts = await numstatOf(root.path)
    const files: GitFileChange[] = readStatus(status)
      .map(({ path, from, status: change, conflict }) => ({
        path,
        from,
        status: change,
        conflict,
        ...(counts.get(path) ??
          (change === 'added'
            ? countOnDisk(resolve(root.path, path))
            : { added: 0, removed: 0, binary: false })),
      }))
      .sort((left, right) => left.path.localeCompare(right.path))

    return { ...base, state: 'ok', files }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code

    return { ...base, state: code === 'ENOENT' ? 'noGit' : 'notRepository', files: [] }
  }
}

/** The container's roots, minus any root a previous one already covers: a nested root has no files of its own. */
const rootsOf = (containerId: string): NamedRoot[] => {
  const container = listChatContainers().find((entry) => entry.id === containerId)
  const named = namedRootsOrHome(container?.roots ?? [], defaultWorkspacePath())
  const roots: NamedRoot[] = []

  for (const root of named) {
    if (!roots.some((seen) => isInside(root.path, seen.path))) {
      roots.push(root)
    }
  }

  return roots
}

const changesOf = async (containerId: string): Promise<GitWorkspaceChanges> => {
  const projects: GitProjectChanges[] = []
  let budget = MAX_FILES
  let truncated = false

  for (const root of rootsOf(containerId)) {
    const project = await projectOf(root)

    if (project.files.length > budget) {
      project.files = project.files.slice(0, budget)
      truncated = true
    }

    budget -= project.files.length
    projects.push(project)
  }

  return { projects, truncated }
}

const showAtHead = async (cwd: string, path: string) => {
  try {
    return await git(cwd, ['show', `HEAD:${path}`])
  } catch {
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
const fileOf = async (project: string, change: GitFileRequest): Promise<GitFileText> => {
  const root = resolve(project)
  const target = resolve(root, change.path)

  if (!isInside(target, root)) {
    return { ok: false, reason: 'missing' }
  }

  const info = statOf(target)

  if (info && info.size > MAX_FILE_BYTES) {
    return { ok: false, reason: 'tooLarge' }
  }

  const original =
    change.status === 'added' ? '' : await showAtHead(root, change.from ?? change.path)

  if (Buffer.byteLength(original, 'utf8') > MAX_FILE_BYTES) {
    return { ok: false, reason: 'tooLarge' }
  }

  const bytes = change.status === 'deleted' ? undefined : info ? readFileSync(target) : undefined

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
}
