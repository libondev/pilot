import type { ChatFileChange } from '../../shared/chat/chat.js'
import type { CheckpointFile, CheckpointEntry } from '../../shared/chat/checkpoints.js'
import type { ConnectionId, WorkspaceLocation } from '../../shared/workspace/connections.js'
import type { ResolvedPath } from './tools/paths.js'
import type { WorkspaceBackend } from './workspace/types.js'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, posix } from 'node:path'
import { chatDatabase } from '../../shared/chat/chat-db.js'
import {
  dropSessionCheckpoints,
  expireCheckpoints,
  insertCheckpoint,
  checkpointsForRollback,
  pruneSessionCheckpoints,
  releaseStaleBlobs,
  retainBlob,
  sessionSnapshots,
  totalSnapshotBytes,
} from '../../shared/chat/checkpoints.js'
import { AppError } from '../../shared/core/app-error.js'
import { mapWithConcurrency } from '../../shared/core/concurrency.js'
import { messageOf } from '../../shared/core/guards.js'
import { dataDir } from '../../shared/storage/json-file.js'
import { isLocalConnectionId, localConnectionId } from '../../shared/workspace/connections.js'
import { logError } from './log.js'
import { resolveExistingPath } from './tools/path-spelling.js'
import { RemoteError } from './workspace/protocol.js'
import { workspaceBackend } from './workspace/registry.js'

/**
 * File snapshots behind `/rewind`: what a turn is about to change, kept until the conversation is cut
 * or the window expires. Only `write` and `edit` are captured, because they name their target; `bash`
 * is out of scope, since a shell can modify anything. `touched` keeps every path the tools named, so a
 * file too large to snapshot is still listed though it cannot be restored. Blobs are content addressed
 * on disk, so dropping a row returns the disk.
 */

/** A file larger than this is not captured: one snapshot must not cost a conversation's budget. */
const maxBlobBytes = 256 * 1024

/** Checkpoints a conversation keeps, newest first; an older turn is only reachable by Git. */
export const checkpointWindow = 100

/** Retention of a snapshot nobody rewinds to, in days. */
const checkpointRetentionDays = 30

/** Total snapshot bytes across the app; the oldest conversations are evicted above it. */
const checkpointMaxBytes = 2 * 1024 ** 3

/** Concurrent turns on one conversation do not exist, so every turn owns its own buffer. */
type TouchedFile = {
  connectionId: ConnectionId
  path: string
  existed: boolean
}

type Turn = {
  sessionId: string
  seq: number
  files: Map<string, CheckpointFile>
  /** Every path a file tool named this turn, with whether it existed then; `files` is the subset
   * whose content could be captured. */
  touched: Map<string, TouchedFile>
}

type RollbackFilePlan = {
  connectionId: ConnectionId
  path: string
  mode: number | null
  action: 'restore' | 'delete'
  /** The blob to write back; null when the file did not exist before the turn. */
  beforeHash: string | null
  /** The file changed after the turn that snapshotted it: restoring would drop that work too. */
  conflict: boolean
}

const fileKeyOf = (location: WorkspaceLocation) => `${location.connectionId}\u0000${location.path}`
const locationOf = (file: Pick<CheckpointFile, 'connectionId' | 'path'>): WorkspaceLocation => ({
  connectionId: file.connectionId,
  path: file.path,
})

const readIfFile = (path: string, maxBytes?: number): { existed: boolean; content?: Buffer } => {
  try {
    const info = statSync(path)

    if (!info.isFile()) {
      return { existed: false }
    }

    if (maxBytes !== undefined && info.size > maxBytes) {
      return { existed: true }
    }

    return { existed: true, content: readFileSync(path) }
  } catch {
    return { existed: false }
  }
}

type CapturedFile = {
  existed: boolean
  content?: Buffer
  mode: number | null
}

const readWorkspaceFile = async (
  location: WorkspaceLocation,
  maxBytes?: number,
): Promise<CapturedFile> => {
  const backend = workspaceBackend(location.connectionId)
  let info

  try {
    info = await backend.fs.stat(location)
  } catch (error) {
    if (error instanceof RemoteError && error.code === 'not_found') {
      return { existed: false, mode: null }
    }

    throw error
  }

  if (info.type !== 'file') {
    return { existed: false, mode: null }
  }

  const mode = info.mode & 0o777

  if (maxBytes !== undefined && info.size > maxBytes) {
    return { existed: true, mode }
  }

  const content = await backend.fs.readFile(
    location,
    maxBytes !== undefined ? { maxBytes } : undefined,
  )

  return { existed: true, content, mode }
}

const stillThere = async (location: WorkspaceLocation): Promise<boolean> => {
  try {
    const info = await workspaceBackend(location.connectionId).fs.stat(location)

    return info.type === 'file'
  } catch (error) {
    if (error instanceof RemoteError && error.code === 'not_found') {
      return false
    }

    return true
  }
}

/** Current content hash for conflict detection; `failed` keeps a connection error from looking like a deleted file. */
const currentHashOf = async (
  location: WorkspaceLocation,
): Promise<{ hash: string | null; failed: boolean }> => {
  try {
    const { existed, content } = await readWorkspaceFile(location)

    return { hash: existed && content ? hashOf(content) : null, failed: false }
  } catch {
    return { hash: null, failed: true }
  }
}

type RollbackPlan = {
  messageId: string
  seq: number
  messages: number
  confirmation?: string
  files: RollbackFilePlan[]
}

type RollbackResult = {
  restored: number
  deleted: number
  failed: { path: string; reason: string }[]
}

const snapshotsDir = () => join(dataDir(), 'snapshots')

const blobPath = (hash: string) => join(snapshotsDir(), hash.slice(0, 2), hash)

const hashOf = (content: Buffer) => createHash('sha256').update(content).digest('hex')

/** Blobs pinned by in-flight turns so cross-session GC never unlinks them before commitTurn. */
const pinnedBlobs = new Map<string, number>()

const pinBlob = (hash: string) => {
  pinnedBlobs.set(hash, (pinnedBlobs.get(hash) ?? 0) + 1)
}

const unpinTurn = (turn: Turn) => {
  for (const file of turn.files.values()) {
    if (!file.beforeHash) {
      continue
    }

    const next = (pinnedBlobs.get(file.beforeHash) ?? 0) - 1

    if (next > 0) {
      pinnedBlobs.set(file.beforeHash, next)
    } else {
      pinnedBlobs.delete(file.beforeHash)
    }
  }
}

const storeBlob = (content: Buffer) => {
  const hash = hashOf(content)
  const target = blobPath(hash)

  try {
    statSync(target)
  } catch {
    mkdirSync(dirname(target), { recursive: true })
    const pending = `${target}.${process.pid}.tmp`
    writeFileSync(pending, content)
    renameSync(pending, target)
  }

  retainBlob(hash, content.byteLength)

  return hash
}

/** The newest user message, which the run already wrote before the turn. */
export const openTurn = (sessionId: string): Turn | null => {
  const row = chatDatabase()
    .prepare(
      `select seq from messages where session_id = ? and role = 'user'
        order by seq desc limit 1`,
    )
    .get(sessionId) as { seq: number } | undefined

  return row ? { sessionId, seq: row.seq, files: new Map(), touched: new Map() } : null
}

export const safeBackendOf = (connectionId: ConnectionId): WorkspaceBackend | null => {
  if (isLocalConnectionId(connectionId)) {
    return null
  }

  try {
    return workspaceBackend(connectionId)
  } catch {
    return null
  }
}

/**
 * Called before a tool runs; only the first touch of a path this turn, since the earliest content is
 * what a rollback has to restore.
 */
export const captureBefore = async (
  turn: Turn | null,
  tool: string,
  args: unknown,
  resolvePath: (path: string) => ResolvedPath,
): Promise<void> => {
  if (!turn || (tool !== 'write' && tool !== 'edit')) {
    return
  }

  try {
    await rememberBefore(turn, tool, args, resolvePath)
  } catch (error) {
    // A snapshot is a convenience: losing one must never be the reason an edit does not run
    logError('chat', 'failed to capture a file for /rewind', error)
  }
}

const rememberBefore = async (
  turn: Turn,
  tool: 'write' | 'edit',
  args: unknown,
  resolvePath: (path: string) => ResolvedPath,
) => {
  const raw = args as { path?: unknown }

  if (typeof raw.path !== 'string' || !raw.path.trim()) {
    return
  }

  const initial = resolvePath(raw.path)
  const initialLocation = initial.location ?? {
    connectionId: localConnectionId,
    path: initial.path,
  }
  const resolved =
    tool === 'edit'
      ? await resolveExistingPath(raw.path, resolvePath, {
          backend: safeBackendOf(initialLocation.connectionId),
        })
      : initial
  const location = resolved.location ?? {
    connectionId: localConnectionId,
    path: resolved.path,
  }
  const key = fileKeyOf(location)

  // The first touch decides the before state; a later one would read the file back mid-turn
  if (turn.touched.has(key)) {
    return
  }

  const { existed, content, mode } = await readWorkspaceFile(location, maxBlobBytes)

  turn.touched.set(key, { connectionId: location.connectionId, path: location.path, existed })

  if (!existed) {
    turn.files.set(key, {
      connectionId: location.connectionId,
      path: location.path,
      mode: null,
      beforeHash: null,
      afterHash: null,
    })

    return
  }

  if (!content) {
    return
  }

  const beforeHash = storeBlob(content)
  pinBlob(beforeHash)
  turn.files.set(key, {
    connectionId: location.connectionId,
    path: location.path,
    mode,
    beforeHash,
    afterHash: null,
  })
}

/** The text a snapshot holds, or undefined when the blob is gone or unreadable. */
const textOf = (content: Buffer | undefined) => content?.toString('utf8')

/** A final newline is not an empty line of its own. */
const linesOf = (text: string) => {
  if (!text) {
    return []
  }

  return (text.endsWith('\n') ? text.slice(0, -1) : text).split('\n')
}

/**
 * Without a diff library: the lines the two versions share at the start and at the end are not part of
 * the change, and both leftovers are.
 */
const lineStats = (before: string, after: string) => {
  const from = linesOf(before)
  const to = linesOf(after)
  let start = 0

  while (start < from.length && start < to.length && from[start] === to[start]) {
    start += 1
  }

  let fromEnd = from.length - 1
  let toEnd = to.length - 1

  while (fromEnd >= start && toEnd >= start && from[fromEnd] === to[toEnd]) {
    fromEnd -= 1
    toEnd -= 1
  }

  return { added: toEnd - start + 1, removed: fromEnd - start + 1 }
}

const changesOf = async (
  turn: Turn,
  files: readonly CheckpointFile[],
  afterByPath: ReadonlyMap<string, Buffer | undefined>,
): Promise<ChatFileChange[]> => {
  const captured = new Map(files.map((file) => [fileKeyOf(file), file]))
  const changes: ChatFileChange[] = []

  for (const [key, seen] of turn.touched) {
    const path = seen.path

    if (!captured.has(key)) {
      if (!seen.existed && !(await stillThere(locationOf(seen)))) {
        continue
      }

      changes.push({ path, status: seen.existed ? 'modified' : 'created' })

      continue
    }

    const file = captured.get(key)!
    const beforeHash = file.beforeHash
    const after = afterByPath.get(key)

    if (beforeHash === null && !after) {
      continue
    }

    if (beforeHash !== null && beforeHash === file.afterHash) {
      continue
    }

    if (!after) {
      const before = beforeHash ? textOf(readBlob(beforeHash)) : undefined

      changes.push({
        path,
        status: 'deleted',
        ...(before === undefined ? {} : { added: 0, removed: linesOf(before).length }),
      })

      continue
    }

    if (beforeHash === null) {
      changes.push({
        path,
        status: seen.existed ? 'modified' : 'created',
        ...(seen.existed ? {} : { added: linesOf(after.toString('utf8')).length, removed: 0 }),
      })

      continue
    }

    const before = textOf(readBlob(beforeHash))

    changes.push({
      path,
      status: 'modified',
      ...(before === undefined ? {} : lineStats(before, after.toString('utf8'))),
    })
  }

  return changes
}

export const commitTurn = async (turn: Turn | null, keep: number): Promise<ChatFileChange[]> => {
  if (!turn) {
    return []
  }

  const afterByPath = new Map<string, Buffer | undefined>()
  const files: CheckpointFile[] = []

  for (const file of turn.files.values()) {
    const current = await readWorkspaceFile(locationOf(file))
    const content = current.existed ? current.content : undefined
    afterByPath.set(fileKeyOf(file), content)
    files.push({
      ...file,
      afterHash: content ? hashOf(content) : null,
    })
  }

  const changes = await changesOf(turn, files, afterByPath)
  const changedFiles = files.filter((file) => file.beforeHash !== file.afterHash)

  try {
    if (changedFiles.length > 0) {
      insertCheckpoint({
        sessionId: turn.sessionId,
        seq: turn.seq,
        files: changedFiles,
      })
      pruneSessionCheckpoints(turn.sessionId, keep)
    }
  } finally {
    unpinTurn(turn)
    turn.files.clear()
    turn.touched.clear()
  }

  return changes
}

/**
 * The file as the turn that answered prompt `seq` found it, and whether something changed it since.
 * Null when retention dropped that turn: a diff without its "before" would be a fiction.
 */
export const turnBefore = async (sessionId: string, seq: number, path: string) => {
  const row = chatDatabase()
    .prepare(
      `select f.connection_id as connectionId, f.before_hash as beforeHash, f.after_hash as afterHash
         from checkpoints c
         join checkpoint_files f on f.checkpoint_id = c.id
        where c.session_id = ? and c.seq = ? and f.path = ?
        order by c.created_at asc, c.rowid asc
        limit 1`,
    )
    .get(sessionId, seq, path) as
    | { connectionId: ConnectionId; beforeHash: string | null; afterHash: string | null }
    | undefined

  if (!row) {
    return null
  }

  const before = row.beforeHash ? textOf(readBlob(row.beforeHash)) : null

  // The index survives the blob it points at for a moment; an empty "before" would read as a new file
  if (row.beforeHash && before === undefined) {
    return null
  }

  const current = await currentHashOf({ connectionId: row.connectionId, path })

  return {
    // A null before is a file the turn created: the diff starts from nothing
    before: before ?? null,
    changedLater: current.failed || current.hash !== row.afterHash,
  }
}

/** The earliest `before` per location, plus what the last turn that touched it left there. */
const planOf = async (entries: readonly CheckpointEntry[]) => {
  const earliest = new Map<string, CheckpointEntry>()
  const latest = new Map<string, CheckpointEntry>()

  for (const entry of entries) {
    const key = fileKeyOf(entry)

    if (!earliest.has(key)) {
      earliest.set(key, entry)
    }

    latest.set(key, entry)
  }

  const conflicts = createHash('sha256')
  const files: RollbackFilePlan[] = []
  const states = await mapWithConcurrency([...earliest.entries()], 8, async ([key, entry]) => ({
    key,
    entry,
    current: await currentHashOf(locationOf(entry)),
  }))

  for (const { key, entry, current } of states) {
    const left = latest.get(key)?.afterHash ?? null
    const conflict = current.failed || (current.hash !== left && current.hash !== entry.beforeHash)

    if (conflict) {
      conflicts.update(
        JSON.stringify([entry.connectionId, entry.path, current.hash, entry.beforeHash]),
      )
    }

    files.push({
      connectionId: entry.connectionId,
      path: entry.path,
      mode: entry.mode,
      // A null `before` is the file the turn created, so the rollback deletes it again
      action: entry.beforeHash ? 'restore' : 'delete',
      beforeHash: entry.beforeHash,
      conflict,
    })
  }

  return {
    files,
    confirmation: files.some((file) => file.conflict) ? conflicts.digest('hex') : undefined,
  }
}

/** What a rollback would do, without touching anything: the dialog shows these numbers. */
export const planRollback = async (
  sessionId: string,
  messageId: string,
): Promise<RollbackPlan | null> => {
  const db = chatDatabase()
  const row = db
    .prepare('select seq, role, created_at from messages where id = ? and session_id = ?')
    .get(messageId, sessionId) as { seq: number; role: string; created_at: string } | undefined

  if (!row || row.role !== 'user') {
    return null
  }

  const messages = db
    .prepare('select count(*) as count from messages where session_id = ? and seq >= ?')
    .get(sessionId, row.seq) as { count: number }

  return {
    messageId,
    seq: row.seq,
    messages: messages.count,
    ...(await planOf(checkpointsForRollback(sessionId, row.seq, row.created_at))),
  }
}

/**
 * Files are restored first: a message cut that succeeded while a file failed would leave the
 * conversation claiming work that is still on disk.
 */
export const applyRollback = async (
  plan: RollbackPlan,
  confirmation?: string,
): Promise<RollbackResult> => {
  if (plan.confirmation !== confirmation) {
    throw new AppError('chat.rollbackChanged')
  }

  let restored = 0
  let deleted = 0
  const failed: { path: string; reason: string }[] = []

  for (const file of plan.files) {
    const location = { connectionId: file.connectionId, path: file.path }

    if (file.action === 'delete') {
      try {
        try {
          await workspaceBackend(file.connectionId).fs.remove(location, { recursive: false })
        } catch (error) {
          if (!(error instanceof RemoteError && error.code === 'not_found')) {
            throw error
          }
        }

        deleted += 1
      } catch (error) {
        failed.push({ path: file.path, reason: messageOf(error) })
      }

      continue
    }

    const content = file.beforeHash ? readBlob(file.beforeHash) : undefined

    if (!content) {
      failed.push({ path: file.path, reason: 'the snapshot is gone' })

      continue
    }

    try {
      const directory = isLocalConnectionId(file.connectionId)
        ? dirname(file.path)
        : posix.dirname(file.path)

      if (directory && directory !== file.path) {
        await workspaceBackend(file.connectionId).fs.mkdir(
          { connectionId: file.connectionId, path: directory },
          { recursive: true },
        )
      }

      await workspaceBackend(file.connectionId).fs.writeFile(location, content, {
        createMode: file.mode ?? 0o644,
        preserveMode: false,
      })
      restored += 1
    } catch (error) {
      failed.push({ path: file.path, reason: messageOf(error) })
    }
  }

  return { restored, deleted, failed }
}

/** Drops the blobs nothing references any more, so the disk follows the index at once. */
export const collectSnapshots = () => {
  for (const blob of releaseStaleBlobs(pinnedBlobs)) {
    rmSync(blobPath(blob.hash), { force: true })
  }
}

/** Retention: the window in days, plus the total-size cap that evicts the oldest conversations. */
export const sweepSnapshots = () => {
  const cutoff = new Date(Date.now() - checkpointRetentionDays * 24 * 60 * 60 * 1000).toISOString()

  expireCheckpoints(cutoff)

  const sessions = sessionSnapshots()

  // Dropping checkpoints leaves blob rows until collectSnapshots, so the total is constant per sweep
  if (sessions.length && totalSnapshotBytes() > checkpointMaxBytes) {
    for (const session of sessions) {
      dropSessionCheckpoints(session.sessionId)
    }
  }

  collectSnapshots()
}

const readBlob = (hash: string) => readIfFile(blobPath(hash)).content
