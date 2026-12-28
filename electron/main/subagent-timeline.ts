import type { ChatMessageRun } from '../../shared/chat/chat-store.js'
import type { ChatSubagentSummary, SharedBoardEntry } from '../../shared/chat/chat.js'
import type {
  SubagentActivity,
  SubagentActivityLane,
  SubagentTimeline,
} from '../../shared/chat/subagent-activity.js'
import {
  listChildToolCallMessages,
  listMessageRuns,
  readChatSessionMeta,
} from '../../shared/chat/chat-store.js'
import { listLatestSharedBoard } from '../../shared/chat/shared-store.js'
import { AppError } from '../../shared/core/app-error.js'
import { agentFor } from './agents.js'
import { listSubagentSummaries } from './chat-broadcast.js'
import { workspaceRootsOf } from './default-workspace.js'

const runEndOf = (run: ChatMessageRun) =>
  typeof run.durationMs === 'number'
    ? new Date(Date.parse(run.createdAt) + run.durationMs).toISOString()
    : undefined

const runStatusOf = (run: ChatMessageRun) => {
  if (run.error) {
    return 'error' as const
  }

  if (run.interrupted || run.stopped) {
    return 'interrupted' as const
  }

  return run.finished ? ('completed' as const) : ('running' as const)
}

const childRunActivity = (
  child: ChatSubagentSummary,
  run: ChatMessageRun,
  isLatest: boolean,
  sourceId: string | undefined,
): SubagentActivity => {
  const endedAt = runEndOf(run)
  const open =
    !run.finished && endedAt === undefined && !run.error && !run.interrupted && !run.stopped
  const live = isLatest && (child.waiting || child.running)
  const status = live && child.waiting ? 'waiting' : runStatusOf(run)

  return {
    id: run.id,
    laneId: `member:${child.agentName}`,
    kind: 'task',
    title: child.title,
    text: run.content || run.error || '',
    startedAt: run.createdAt,
    ...(endedAt ? { endedAt } : {}),
    ...(open ? { open: true } : {}),
    status,
    ...(sourceId ? { from: sourceId } : {}),
  }
}

const buildOrdinaryTimeline = async (
  sessionId: string,
  children: readonly ChatSubagentSummary[],
): Promise<SubagentTimeline> => {
  const meta = readChatSessionMeta(sessionId)!
  const agent = meta.agentId
    ? await agentFor(workspaceRootsOf(meta.containerId), meta.agentId)
    : null
  const lanes: SubagentActivityLane[] = [
    { id: 'main', label: agent?.name || meta.agentId || 'Agent', role: 'orchestrator' },
  ]
  const memberLaneIds = new Set<string>()
  const activities: SubagentActivity[] = []

  for (const run of listMessageRuns(sessionId)) {
    const endedAt = runEndOf(run)
    const open =
      !run.finished && endedAt === undefined && !run.error && !run.interrupted && !run.stopped

    activities.push({
      id: run.id,
      laneId: 'main',
      kind: 'turn',
      text: run.content || run.error || '',
      startedAt: run.createdAt,
      ...(endedAt ? { endedAt } : {}),
      ...(open ? { open: true } : {}),
      status: runStatusOf(run),
    })
  }

  const childToolMessages = listChildToolCallMessages(sessionId)

  for (const child of children) {
    const laneId = `member:${child.agentName}`

    if (!memberLaneIds.has(laneId)) {
      memberLaneIds.add(laneId)
      lanes.push({ id: laneId, label: child.agentName, role: 'agent' })
    }

    const runs = listMessageRuns(child.id)
    const sourceId = childToolMessages.get(child.id)

    if (!runs.length) {
      activities.push({
        id: child.id,
        laneId,
        kind: 'task',
        title: child.title,
        text: '',
        startedAt: child.createdAt,
        ...(child.running ? { open: true } : { endedAt: child.updatedAt }),
        status: child.waiting
          ? 'waiting'
          : child.running
            ? 'running'
            : child.runStatus === 'error'
              ? 'error'
              : child.runStatus === 'interrupted'
                ? 'interrupted'
                : 'completed',
        ...(sourceId ? { from: sourceId } : {}),
      })

      continue
    }

    runs.forEach((run, index) => {
      const previous = index > 0 ? runs[index - 1]?.id : sourceId
      const activity = childRunActivity(child, run, index === runs.length - 1, previous)

      activities.push(activity)
    })
  }

  return { lanes, activities }
}

const laneIdOf = (name: string, leaderName: string) => {
  if (name === 'User') {
    return 'user'
  }

  return name === leaderName ? 'leader' : `member:${name}`
}

const buildSharedTimeline = (
  sessionId: string,
  children: readonly ChatSubagentSummary[],
): SubagentTimeline => {
  const entries = listLatestSharedBoard(sessionId, 500)
  const leaderName = entries.find((entry) => entry.kind === 'dispatch')?.authorName || 'Leader'
  const resolveName = (id: string) => children.find((item) => item.agentId === id)?.agentName ?? id
  const authorOf = (entry: SharedBoardEntry) => entry.authorName || 'System'
  const targetsOf = (entry: SharedBoardEntry): string[] => {
    if (entry.kind === 'dispatch') {
      return entry.targetAgentId ? [resolveName(entry.targetAgentId)] : []
    }

    if (entry.kind === 'result' || entry.kind === 'error') {
      return [leaderName]
    }

    return (entry.mentions ?? []).map(resolveName)
  }
  const names: string[] = []
  const addName = (name: string) => {
    const trimmed = name.trim()

    if (trimmed && !names.includes(trimmed)) {
      names.push(trimmed)
    }
  }

  addName(leaderName)

  for (const entry of entries) {
    addName(authorOf(entry))

    for (const target of targetsOf(entry)) {
      addName(target)
    }
  }

  for (const child of children) {
    addName(child.agentName)
  }

  const lanes: SubagentActivityLane[] = names.map((name) => ({
    id: laneIdOf(name, leaderName),
    label: name,
    role: name === leaderName ? 'orchestrator' : name === 'User' ? 'user' : 'agent',
  }))

  const entryBySeq = new Map(entries.map((entry) => [entry.seq, entry] as const))
  const replyBySeq = new Map<number, SharedBoardEntry>()

  for (const entry of entries) {
    if (entry.replyToSeq !== undefined && !replyBySeq.has(entry.replyToSeq)) {
      replyBySeq.set(entry.replyToSeq, entry)
    }
  }

  const statusOf = (entry: SharedBoardEntry): SubagentActivity['status'] => {
    if (entry.kind === 'result') {
      return 'completed'
    }

    if (entry.kind === 'error') {
      return 'error'
    }

    if (entry.kind !== 'dispatch') {
      return undefined
    }

    const reply = replyBySeq.get(entry.seq)

    if (reply) {
      return reply.kind === 'error' ? 'error' : 'completed'
    }

    const target = entry.targetAgentId ? resolveName(entry.targetAgentId) : null
    const active = children.find(
      (item) => item.agentName === target && (item.running || item.waiting),
    )

    if (active) {
      return active.waiting ? 'waiting' : 'running'
    }

    return 'pending'
  }

  const activities: SubagentActivity[] = entries.map((entry) => {
    const source = entry.replyToSeq === undefined ? undefined : entryBySeq.get(entry.replyToSeq)
    const status = statusOf(entry)
    const targetLaneIds = [
      ...new Set(targetsOf(entry).map((name) => laneIdOf(name, leaderName))),
    ] as string[]

    return {
      id: entry.id,
      laneId: laneIdOf(authorOf(entry), leaderName),
      kind: entry.kind,
      text: entry.body,
      startedAt: entry.createdAt,
      seq: entry.seq,
      ...(status ? { status } : {}),
      ...(source ? { from: source.id } : {}),
      ...(targetLaneIds.length ? { targetLaneIds } : { broadcast: true }),
    }
  })

  return { lanes, activities }
}

export const buildSubagentTimeline = async (sessionId: string): Promise<SubagentTimeline> => {
  const meta = readChatSessionMeta(sessionId)

  if (!meta) {
    throw new AppError('chat.notFound')
  }

  const children = listSubagentSummaries(sessionId)

  return meta.squadId || children.length > 0
    ? buildSharedTimeline(sessionId, children)
    : await buildOrdinaryTimeline(sessionId, children)
}
