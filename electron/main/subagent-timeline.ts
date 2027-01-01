import type { ChatMessageRun } from '../../shared/chat/chat-store.js'
import type { ChatSubagentSummary, SharedBoardEntry } from '../../shared/chat/chat.js'
import type {
  SubagentActivity,
  SubagentActivityKind,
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
import { leaderMentionTarget } from '../../shared/squads/mentions.js'
import { agentFor } from './agents.js'
import { listSubagentSummaries } from './chat-broadcast.js'
import { workspaceRootsOf } from './default-workspace.js'
import { resolveSquadContext } from './squad-runtime.js'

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
    sessionId: child.id,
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
        sessionId: child.id,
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

const buildSharedTimeline = async (
  sessionId: string,
  children: readonly ChatSubagentSummary[],
): Promise<SubagentTimeline> => {
  const meta = readChatSessionMeta(sessionId)!
  const roots = workspaceRootsOf(meta.containerId)
  const squadContext = await resolveSquadContext(roots, meta.squadId)
  const leaderAgent = meta.agentId ? await agentFor(roots, meta.agentId) : squadContext.leader
  const entries = listLatestSharedBoard(sessionId, 500)
  const leaderLabel =
    leaderAgent?.name ||
    entries.find((entry) => entry.authorSessionId === sessionId)?.authorName ||
    'Leader'

  const agentNameById = new Map<string, string>()

  for (const agent of squadContext.activeAgents) {
    agentNameById.set(agent.id, agent.name)
  }

  for (const child of children) {
    if (child.agentId && !agentNameById.has(child.agentId)) {
      agentNameById.set(child.agentId, child.agentName)
    }
  }

  for (const entry of entries) {
    if (entry.authorAgentId && entry.authorSessionId !== sessionId && entry.authorName) {
      if (!agentNameById.has(entry.authorAgentId)) {
        agentNameById.set(entry.authorAgentId, entry.authorName)
      }
    }
  }

  const lanesById = new Map<string, SubagentActivityLane>()
  const ensureLane = (id: string, label: string, role: SubagentActivityLane['role']) => {
    if (!lanesById.has(id)) {
      lanesById.set(id, { id, label, role })
    }
  }

  const authorLaneIdOf = (
    entry: SharedBoardEntry,
  ): { id: string; label: string; role: SubagentActivityLane['role'] } => {
    if (entry.authorSessionId === sessionId) {
      return { id: 'leader', label: leaderLabel, role: 'orchestrator' }
    }

    if (entry.authorAgentId) {
      return {
        id: `member:${entry.authorAgentId}`,
        label: agentNameById.get(entry.authorAgentId) ?? (entry.authorName || entry.authorAgentId),
        role: 'agent',
      }
    }

    if (!entry.authorSessionId && entry.authorName === 'User') {
      return { id: 'user', label: 'User', role: 'user' }
    }

    const name = entry.authorName || 'System'

    return { id: `memberName:${name}`, label: name, role: 'agent' }
  }

  const targetLaneOf = (
    target: string,
  ): { id: string; label: string; role: SubagentActivityLane['role'] } => {
    if (target === leaderMentionTarget) {
      return { id: 'leader', label: leaderLabel, role: 'orchestrator' }
    }

    return {
      id: `member:${target}`,
      label: agentNameById.get(target) ?? target,
      role: 'agent',
    }
  }

  const terminalKindOf = (entry: SharedBoardEntry): SubagentActivityKind | undefined => {
    if (entry.kind === 'result' || entry.kind === 'error') {
      return entry.kind
    }

    if (entry.kind === 'update' && entry.outcome === 'aborted') {
      return 'aborted'
    }

    return undefined
  }

  const terminalStatusOf = (entry: SharedBoardEntry): SubagentActivity['status'] => {
    const kind = terminalKindOf(entry)

    if (kind === 'result') {
      return 'completed'
    }

    if (kind === 'error') {
      return 'error'
    }

    return kind === 'aborted' ? 'interrupted' : undefined
  }

  const targetsOf = (entry: SharedBoardEntry): string[] => {
    if (entry.kind === 'dispatch') {
      return entry.targetAgentId ? [entry.targetAgentId] : []
    }

    if (terminalKindOf(entry) !== undefined) {
      return [leaderMentionTarget]
    }

    return entry.mentions ?? []
  }

  ensureLane('leader', leaderLabel, 'orchestrator')

  for (const entry of entries) {
    const author = authorLaneIdOf(entry)
    ensureLane(author.id, author.label, author.role)

    for (const target of targetsOf(entry)) {
      const lane = targetLaneOf(target)
      ensureLane(lane.id, lane.label, lane.role)
    }
  }

  for (const child of children) {
    if (child.agentId) {
      ensureLane(
        `member:${child.agentId}`,
        agentNameById.get(child.agentId) ?? child.agentName,
        'agent',
      )
    } else {
      ensureLane(`memberName:${child.agentName}`, child.agentName, 'agent')
    }
  }

  const entryBySeq = new Map(entries.map((entry) => [entry.seq, entry] as const))
  const terminalReplyBySeq = new Map<number, SharedBoardEntry>()
  /** The first terminal reply a dispatch got: when the leader received the member's answer. */
  const dispatchEndedAtBySeq = new Map<number, string>()

  for (const entry of entries) {
    if (entry.replyToSeq !== undefined && terminalKindOf(entry) !== undefined) {
      terminalReplyBySeq.set(entry.replyToSeq, entry)

      if (!dispatchEndedAtBySeq.has(entry.replyToSeq)) {
        dispatchEndedAtBySeq.set(entry.replyToSeq, entry.createdAt)
      }
    }
  }

  const statusOf = (entry: SharedBoardEntry): SubagentActivity['status'] => {
    const terminalStatus = terminalStatusOf(entry)

    if (terminalStatus) {
      return terminalStatus
    }

    if (entry.kind !== 'dispatch') {
      return undefined
    }

    const reply = terminalReplyBySeq.get(entry.seq)

    if (reply) {
      return terminalStatusOf(reply)
    }

    const matched = entry.threadId
      ? children.find((item) => item.id === entry.threadId)
      : children.find(
          (item) => item.agentId === entry.targetAgentId && (item.running || item.waiting),
        )

    if (matched) {
      if (matched.waiting) {
        return 'waiting'
      }

      if (matched.running) {
        return 'running'
      }

      if (matched.runStatus === 'error') {
        return 'error'
      }

      if (matched.runStatus === 'interrupted') {
        return 'interrupted'
      }

      if (matched.runStatus === 'done') {
        return 'completed'
      }
    }

    return 'pending'
  }

  const childById = new Map(children.map((child) => [child.id, child] as const))
  const childSessionIdOf = (entry: SharedBoardEntry): string | undefined => {
    if (entry.threadId && childById.has(entry.threadId)) {
      return entry.threadId
    }

    if (entry.authorSessionId && childById.has(entry.authorSessionId)) {
      return entry.authorSessionId
    }

    return undefined
  }
  const childRunsByDispatch = new Map<
    number,
    { child: ChatSubagentSummary; runs: ChatMessageRun[] }
  >()
  const fallbackWorkByDispatch = new Map<number, string>()

  for (const entry of entries) {
    if (entry.kind !== 'dispatch' || !entry.targetAgentId) {
      continue
    }

    const child = entry.threadId ? childById.get(entry.threadId) : undefined
    const runs = child ? listMessageRuns(child.id) : []

    if (child && runs.length) {
      childRunsByDispatch.set(entry.seq, { child, runs })
    } else {
      fallbackWorkByDispatch.set(entry.seq, `${entry.id}:work`)
    }
  }

  const sourceSpanForEntry = (
    entry: SharedBoardEntry,
    source: SharedBoardEntry,
  ): { id: string; hasRunContent: boolean } => {
    const dispatched = childRunsByDispatch.get(source.seq)

    if (dispatched) {
      const at = Date.parse(entry.createdAt)
      const matched =
        [...dispatched.runs].reverse().find((run) => Date.parse(run.createdAt) <= at) ??
        dispatched.runs[0]

      if (matched) {
        return { id: matched.id, hasRunContent: Boolean(matched.content.trim()) }
      }
    }

    return { id: fallbackWorkByDispatch.get(source.seq) ?? source.id, hasRunContent: false }
  }

  const activities: SubagentActivity[] = entries.flatMap((entry) => {
    const source = entry.replyToSeq === undefined ? undefined : entryBySeq.get(entry.replyToSeq)
    const status = statusOf(entry)
    const sourceSpan = source ? sourceSpanForEntry(entry, source) : undefined
    const sourceId = sourceSpan?.id
    const targetLaneIds = [...new Set(targetsOf(entry).map((target) => targetLaneOf(target).id))]
    const author = authorLaneIdOf(entry)
    const terminalKind = terminalKindOf(entry)
    const delivered = terminalKind !== undefined && sourceSpan !== undefined
    const incremental =
      entry.kind === 'result' && entry.outcome === 'completed' && sourceSpan?.hasRunContent === true
    const childSessionId = childSessionIdOf(entry)
    const event: SubagentActivity = {
      id: entry.id,
      laneId: delivered ? 'leader' : author.id,
      ...(childSessionId ? { sessionId: childSessionId } : {}),
      kind: terminalKind ?? entry.kind,
      text: incremental ? '' : entry.body,
      startedAt: entry.createdAt,
      seq: entry.seq,
      ...(delivered ? { authorLaneId: author.id } : {}),
      ...(incremental ? { files: entry.files ?? [] } : {}),
      ...(status ? { status } : {}),
      ...(sourceId ? { from: sourceId } : {}),
      ...(targetLaneIds.length ? { targetLaneIds } : { broadcast: true }),
    }

    if (entry.kind !== 'dispatch' || !entry.targetAgentId) {
      return [event]
    }

    // The dispatch is an instant on the leader's lane; the work it handed over is the span on the assignee's lane.
    const laneId = targetLaneOf(entry.targetAgentId).id
    const dispatched = childRunsByDispatch.get(entry.seq)

    if (dispatched) {
      const spans = dispatched.runs.map((run, index): SubagentActivity => {
        const endedAt = runEndOf(run)
        const latest = index === dispatched.runs.length - 1
        const live = latest && (dispatched.child.waiting || dispatched.child.running)
        const spanStatus = live && dispatched.child.waiting ? 'waiting' : runStatusOf(run)
        const open =
          !run.finished && endedAt === undefined && !run.error && !run.interrupted && !run.stopped
        const previous = index > 0 ? dispatched.runs[index - 1] : undefined

        return {
          id: run.id,
          laneId,
          sessionId: dispatched.child.id,
          kind: 'task',
          title: dispatched.child.title,
          text: run.content || run.error || '',
          startedAt: run.createdAt,
          ...(endedAt ? { endedAt } : {}),
          ...(open ? { open: true } : {}),
          status: spanStatus,
          from: previous ? previous.id : entry.id,
        }
      })

      return [event, ...spans]
    }

    const workId = fallbackWorkByDispatch.get(entry.seq)

    if (!workId) {
      return [event]
    }

    const endedAt = dispatchEndedAtBySeq.get(entry.seq)
    const open = endedAt === undefined && (status === 'running' || status === 'waiting')
    const work: SubagentActivity = {
      id: workId,
      laneId,
      ...(childSessionId ? { sessionId: childSessionId } : {}),
      kind: 'task',
      text: entry.body,
      startedAt: entry.createdAt,
      ...(endedAt ? { endedAt } : {}),
      ...(open ? { open: true } : {}),
      ...(status ? { status } : {}),
      from: entry.id,
    }

    return [event, work]
  })

  return { lanes: [...lanesById.values()], activities }
}

export const buildSubagentTimeline = async (sessionId: string): Promise<SubagentTimeline> => {
  const meta = readChatSessionMeta(sessionId)

  if (!meta) {
    throw new AppError('chat.notFound')
  }

  const children = listSubagentSummaries(sessionId)

  return meta.squadId || children.length > 0
    ? await buildSharedTimeline(sessionId, children)
    : await buildOrdinaryTimeline(sessionId, children)
}
