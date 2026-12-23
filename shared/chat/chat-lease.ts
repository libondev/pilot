import type { DatabaseSync } from 'node:sqlite'
import process from 'node:process'
import { AppError } from '../core/app-error.js'
import { chatDatabase, transaction } from './chat-db.js'
import { assertSessionId } from './chat-ids.js'
import { repairInterruptedReply } from './tool-intents.js'

/** How long an instance may go without a heartbeat before its leases are considered abandoned. */
const instanceStaleMs = 3 * 60 * 1000

type OpenRunRow = {
  id: string
  session_id: string
  message_id: string
  owner: string
}

const pidAlive = (pid: number) => {
  try {
    process.kill(pid, 0)

    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

/** A registered instance is alive while its process exists and its heartbeat is recent. */
const instanceAlive = (db: DatabaseSync, id: string, now: number) => {
  const row = db.prepare('select pid, heartbeat_at from instances where id = ?').get(id) as
    | { pid: number; heartbeat_at: string }
    | undefined

  if (!row || !pidAlive(row.pid)) {
    return false
  }

  const beat = Date.parse(row.heartbeat_at)

  return Number.isFinite(beat) && now - beat <= instanceStaleMs
}

const openRunOf = (db: DatabaseSync, sessionId: string) =>
  db
    .prepare(
      'select id, session_id, message_id, owner from runs where session_id = ? and ended_at is null',
    )
    .get(sessionId) as OpenRunRow | undefined

/**
 * The dead owner's reply stops at its last snapshot: nothing else will ever finish it. Tool calls it
 * left running are answered first, so the next turn replays a transcript that ends on a result.
 */
const settleInterruptedRun = (db: DatabaseSync, run: OpenRunRow, now: string) => {
  repairInterruptedReply(db, run)
  db.prepare('update messages set interrupted = 1, finished = 1 where id = ?').run(run.message_id)
  db.prepare('update runs set ended_at = ? where id = ?').run(now, run.id)
  db.prepare(
    `update sessions set updated_at = ?, run_status = 'interrupted', unread = 1 where id = ?`,
  ).run(now, run.session_id)
}

/**
 * One turn per conversation across every process sharing the database: a live owner keeps the
 * session busy, a dead owner's lease is settled on the spot so a crash cannot block the session.
 */
export const ensureSessionIdle = (db: DatabaseSync, sessionId: string) => {
  const open = openRunOf(db, sessionId)

  if (!open) {
    return
  }

  const now = Date.now()

  if (instanceAlive(db, open.owner, now)) {
    throw new AppError('chat.busy')
  }

  settleInterruptedRun(db, open, new Date(now).toISOString())
  db.prepare('delete from runs where id = ?').run(open.id)
}

/** True when another live instance holds an open lease on the session. */
export const heldByLiveOwner = (
  db: DatabaseSync,
  sessionId: string,
  owner: string,
  now: number,
) => {
  const open = openRunOf(db, sessionId)

  return Boolean(open && open.owner !== owner && instanceAlive(db, open.owner, now))
}

/** For a long job that holds no lease (a manual compaction): refuses while an instance runs the session. */
export const assertSessionIdle = (sessionId: string) =>
  transaction(() => ensureSessionIdle(chatDatabase(), assertSessionId(sessionId)))

export const registerInstance = (id: string, pid: number) => {
  chatDatabase()
    .prepare(
      `insert into instances (id, pid, heartbeat_at) values (?, ?, ?)
       on conflict (id) do update set pid = excluded.pid, heartbeat_at = excluded.heartbeat_at`,
    )
    .run(id, pid, new Date().toISOString())
}

export const heartbeatInstance = (id: string) => {
  chatDatabase()
    .prepare('update instances set heartbeat_at = ? where id = ?')
    .run(new Date().toISOString(), id)
}

export const unregisterInstance = (id: string) => {
  chatDatabase().prepare('delete from instances where id = ?').run(id)
}

/**
 * A lease belongs to the instance that opened it; only a dead owner's open run is a crash. A live
 * owner's rows stay untouched: that instance may be writing the reply right now.
 */
export const recoverInterruptedRuns = () =>
  transaction(() => {
    const db = chatDatabase()
    const now = Date.now()
    const nowIso = new Date(now).toISOString()

    for (const row of db.prepare('select id from instances').all() as { id: string }[]) {
      if (!instanceAlive(db, row.id, now)) {
        db.prepare('delete from instances where id = ?').run(row.id)
      }
    }

    // Dead instances were pruned above, so a remaining row means a live owner
    const live = new Set(
      (db.prepare('select id from instances').all() as { id: string }[]).map((row) => row.id),
    )
    const runs = db
      .prepare(
        'select id, session_id, message_id, owner from runs where ended_at is null order by started_at',
      )
      .all() as OpenRunRow[]
    const recovered: string[] = []

    for (const run of runs) {
      if (live.has(run.owner)) {
        continue
      }

      settleInterruptedRun(db, run, nowIso)
      recovered.push(run.session_id)
    }

    // Bookkeeping rows of dead instances go; a live owner keeps its settled leases because its
    // post-finish writes (changed files, suggestions) still look them up by run id.
    db.prepare(
      'delete from runs where ended_at is not null and owner not in (select id from instances)',
    ).run()

    return recovered
  })
