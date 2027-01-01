import type { ChatSubagentSummary } from '../../shared/chat/chat.js'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import { chatDatabase, closeChatDatabase } from '../../shared/chat/chat-db.js'
import { registerInstance, unregisterInstance } from '../../shared/chat/chat-lease.js'
import { startSession } from '../../shared/chat/chat-store.js'
import { defaultChatContainerId } from '../../shared/chat/chat.js'
import { postSharedBoard } from '../../shared/chat/shared-store.js'
import { setDataDirForTest } from '../../shared/storage/json-file.js'

let children: ChatSubagentSummary[] = []

vi.mock('./agents.js', () => ({
  agentFor: async () => null,
  agentsForRoots: async () => [
    {
      id: 'architect',
      name: 'Architect',
      description: 'Lead',
      model: null,
      effort: null,
      prompt: '',
      profile: { tools: {}, skillScope: 'inherit', skillNames: [], instructionScope: 'inherit' },
      path: '/agents/architect.md',
      source: 'global',
      workspace: null,
      writable: true,
    },
    {
      id: 'worker',
      name: 'Worker',
      description: 'Edit',
      model: null,
      effort: null,
      prompt: '',
      profile: { tools: {}, skillScope: 'inherit', skillNames: [], instructionScope: 'inherit' },
      path: '/agents/worker.md',
      source: 'builtin',
      workspace: null,
      writable: false,
    },
  ],
}))

vi.mock('./squad-runtime.js', () => ({
  resolveSquadContext: async () => ({
    squad: {
      id: 'dev-team',
      name: 'Dev Team',
      description: 'Team',
      leaderId: 'architect',
      members: [{ agentId: 'worker', role: 'Edit' }],
      peerCommunication: true,
      maxWakeups: 12,
      prompt: '',
      path: '/squads/dev-team.md',
      source: 'builtin',
      workspace: null,
      writable: false,
    },
    leader: {
      id: 'architect',
      name: 'Architect',
      description: 'Lead',
      model: null,
      effort: null,
      prompt: '',
      profile: { tools: {}, skillScope: 'inherit', skillNames: [], instructionScope: 'inherit' },
      path: '/agents/architect.md',
      source: 'global',
      workspace: null,
      writable: true,
    },
    roster: [],
    activeAgents: [
      {
        id: 'architect',
        name: 'Architect',
        description: 'Lead',
        model: null,
        effort: null,
        prompt: '',
        profile: { tools: {}, skillScope: 'inherit', skillNames: [], instructionScope: 'inherit' },
        path: '/agents/architect.md',
        source: 'global',
        workspace: null,
        writable: true,
      },
      {
        id: 'worker',
        name: 'Worker',
        description: 'Edit',
        model: null,
        effort: null,
        prompt: '',
        profile: { tools: {}, skillScope: 'inherit', skillNames: [], instructionScope: 'inherit' },
        path: '/agents/worker.md',
        source: 'builtin',
        workspace: null,
        writable: false,
      },
    ],
  }),
}))

vi.mock('./chat-broadcast.js', () => ({
  listSubagentSummaries: () => children,
}))

vi.mock('./default-workspace.js', () => ({
  workspaceRootsOf: () => [],
}))

const { buildSubagentTimeline } = await import('./subagent-timeline.js')

let dataPath = ''
const owner = `timeline-test-${randomUUID()}`

describe('subagent-timeline', () => {
  beforeEach(() => {
    dataPath = mkdtempSync(join(tmpdir(), 'pilot-timeline-'))
    setDataDirForTest(dataPath)
    registerInstance(owner, process.pid)
    children = []
  })

  afterEach(() => {
    try {
      unregisterInstance(owner)
    } catch {
      // ignore if already removed
    }
    closeChatDatabase()
    setDataDirForTest(undefined)
    rmSync(dataPath, { recursive: true, force: true })
  })

  it('routes @leader mentions to the leader lane, keeps custom leader notes in leader lane, and ignores intermediate updates for dispatch status', async () => {
    const rootId = randomUUID()
    const childId = randomUUID()

    startSession({
      id: rootId,
      containerId: defaultChatContainerId,
      squadId: 'dev-team',
      model: { providerId: 'test', modelId: 'm' },
      effort: 'off',
      prompt: 'ship feature',
      runId: randomUUID(),
      owner,
      replyId: randomUUID(),
    })

    children = [
      {
        id: childId,
        parentSessionId: rootId,
        agentId: 'worker',
        agentName: 'Worker',
        model: { providerId: 'test', modelId: 'm' },
        title: 'Implement patch',
        createdAt: '2026-01-01T00:00:01.000Z',
        updatedAt: '2026-01-01T00:00:02.000Z',
        runStatus: null,
        running: true,
        waiting: null,
        messageCount: 1,
      },
    ]

    const note = postSharedBoard(rootId, {
      authorSessionId: rootId,
      authorAgentId: 'architect',
      authorName: 'Architect',
      kind: 'note',
      body: 'Starting coordination',
    })
    const dispatch = postSharedBoard(rootId, {
      authorSessionId: rootId,
      authorAgentId: 'architect',
      authorName: 'Architect',
      kind: 'dispatch',
      body: 'Implement the fix',
      threadId: childId,
      targetAgentId: 'worker',
    })
    const update = postSharedBoard(rootId, {
      authorSessionId: childId,
      authorAgentId: 'worker',
      authorName: 'Worker',
      kind: 'update',
      body: '@leader halfway done',
      mentions: ['leader'],
      threadId: childId,
      replyToSeq: dispatch.seq,
    })

    const timeline = await buildSubagentTimeline(rootId)

    expect(timeline.lanes.map((lane) => lane.id)).toEqual(['leader', 'member:worker'])
    expect(timeline.lanes.find((lane) => lane.id === 'leader')?.label).toBe('Architect')

    const noteActivity = timeline.activities.find((entry) => entry.id === note.id)
    const dispatchActivity = timeline.activities.find((entry) => entry.id === dispatch.id)
    const workActivity = timeline.activities.find((entry) => entry.id === `${dispatch.id}:work`)
    const updateActivity = timeline.activities.find((entry) => entry.id === update.id)

    expect(noteActivity?.laneId).toBe('leader')
    expect(noteActivity?.sessionId).toBeUndefined()
    expect(dispatchActivity?.sessionId).toBe(childId)
    expect(dispatchActivity?.status).toBe('running')
    expect(dispatchActivity?.endedAt).toBeUndefined()
    expect(dispatchActivity?.open).toBeUndefined()
    expect(workActivity).toMatchObject({
      laneId: 'member:worker',
      sessionId: childId,
      kind: 'task',
      startedAt: dispatch.createdAt,
      status: 'running',
      open: true,
      from: dispatch.id,
    })
    expect(updateActivity?.sessionId).toBe(childId)
    expect(updateActivity?.targetLaneIds).toEqual(['leader'])
    expect(updateActivity?.from).toBe(workActivity?.id)

    const error = postSharedBoard(rootId, {
      authorSessionId: childId,
      authorAgentId: 'worker',
      authorName: 'Worker',
      kind: 'error',
      body: 'Build failed',
      threadId: childId,
      replyToSeq: dispatch.seq,
    })

    const afterError = await buildSubagentTimeline(rootId)
    const dispatchAfter = afterError.activities.find((entry) => entry.id === dispatch.id)
    const workAfter = afterError.activities.find((entry) => entry.id === `${dispatch.id}:work`)
    const errorActivity = afterError.activities.find((entry) => entry.id === error.id)

    expect(dispatchAfter?.status).toBe('error')
    expect(dispatchAfter?.endedAt).toBeUndefined()
    expect(workAfter?.status).toBe('error')
    expect(workAfter?.endedAt).toBe(error.createdAt)
    expect(workAfter?.open).toBeUndefined()
    expect(errorActivity).toMatchObject({
      laneId: 'leader',
      authorLaneId: 'member:worker',
      sessionId: childId,
      kind: 'error',
      text: 'Build failed',
      status: 'error',
      targetLaneIds: ['leader'],
    })
    expect(errorActivity?.from).toBe(workAfter?.id)
  })

  it('gives each child run its own work span and matches replies to the run that produced them', async () => {
    const rootId = randomUUID()
    const childId = randomUUID()
    const firstReplyId = randomUUID()
    const secondReplyId = randomUUID()
    const db = chatDatabase()

    startSession({
      id: rootId,
      containerId: defaultChatContainerId,
      squadId: 'dev-team',
      model: { providerId: 'test', modelId: 'm' },
      effort: 'off',
      prompt: 'ship feature',
      runId: randomUUID(),
      owner,
      replyId: randomUUID(),
    })
    startSession({
      id: childId,
      containerId: defaultChatContainerId,
      parentSessionId: rootId,
      agentId: 'worker',
      subagentName: 'Worker',
      title: 'Implement patch',
      model: { providerId: 'test', modelId: 'm' },
      effort: 'off',
      prompt: 'review change',
      runId: randomUUID(),
      owner,
      replyId: firstReplyId,
    })

    db.prepare(
      'update messages set created_at = ?, parts = ?, duration_ms = ?, finished = 1 where id = ?',
    ).run(
      '2026-01-01T00:00:01.000Z',
      JSON.stringify([{ id: 'p1', type: 'text', text: 'first review' }]),
      360_000,
      firstReplyId,
    )
    db.prepare(
      `insert into messages (id, session_id, seq, role, created_at, parts, duration_ms, finished)
       values (?, ?, (select coalesce(max(seq), 0) + 1 from messages where session_id = ?),
               'assistant', ?, ?, ?, 1)`,
    ).run(
      secondReplyId,
      childId,
      childId,
      '2026-01-01T00:10:00.000Z',
      JSON.stringify([{ id: 'p2', type: 'text', text: 'second review' }]),
      55_000,
    )

    const dispatch = postSharedBoard(rootId, {
      authorSessionId: rootId,
      authorAgentId: 'architect',
      authorName: 'Architect',
      kind: 'dispatch',
      body: 'Assigned "Implement patch" to Worker',
      threadId: childId,
      targetAgentId: 'worker',
    })
    const firstResult = postSharedBoard(rootId, {
      authorSessionId: childId,
      authorAgentId: 'worker',
      authorName: 'Worker',
      kind: 'result',
      body: 'first result',
      threadId: childId,
      replyToSeq: dispatch.seq,
    })
    const secondResult = postSharedBoard(rootId, {
      authorSessionId: childId,
      authorAgentId: 'worker',
      authorName: 'Worker',
      kind: 'result',
      body: 'second result',
      threadId: childId,
      replyToSeq: dispatch.seq,
    })
    const setCreatedAt = db.prepare('update shared_board set created_at = ? where id = ?')

    setCreatedAt.run('2026-01-01T00:00:00.000Z', dispatch.id)
    setCreatedAt.run('2026-01-01T00:06:01.050Z', firstResult.id)
    setCreatedAt.run('2026-01-01T00:10:55.050Z', secondResult.id)

    children = [
      {
        id: childId,
        parentSessionId: rootId,
        agentId: 'worker',
        agentName: 'Worker',
        model: { providerId: 'test', modelId: 'm' },
        title: 'Implement patch',
        createdAt: '2026-01-01T00:00:00.500Z',
        updatedAt: '2026-01-01T00:10:55.050Z',
        runStatus: 'done',
        running: false,
        waiting: null,
        messageCount: 2,
      },
    ]

    const timeline = await buildSubagentTimeline(rootId)
    const dispatchActivity = timeline.activities.find((entry) => entry.id === dispatch.id)
    const firstSpan = timeline.activities.find((entry) => entry.id === firstReplyId)
    const secondSpan = timeline.activities.find((entry) => entry.id === secondReplyId)
    const firstResultActivity = timeline.activities.find((entry) => entry.id === firstResult.id)
    const secondResultActivity = timeline.activities.find((entry) => entry.id === secondResult.id)

    expect(dispatchActivity?.endedAt).toBeUndefined()
    expect(dispatchActivity?.open).toBeUndefined()
    expect(timeline.activities.filter((entry) => entry.kind === 'task')).toHaveLength(2)
    expect(firstSpan).toMatchObject({
      laneId: 'member:worker',
      sessionId: childId,
      kind: 'task',
      title: 'Implement patch',
      text: 'first review',
      startedAt: '2026-01-01T00:00:01.000Z',
      endedAt: '2026-01-01T00:06:01.000Z',
      status: 'completed',
      from: dispatch.id,
    })
    expect(secondSpan).toMatchObject({
      laneId: 'member:worker',
      sessionId: childId,
      kind: 'task',
      text: 'second review',
      startedAt: '2026-01-01T00:10:00.000Z',
      endedAt: '2026-01-01T00:10:55.000Z',
      status: 'completed',
      from: firstReplyId,
    })
    expect(firstResultActivity).toMatchObject({
      laneId: 'leader',
      authorLaneId: 'member:worker',
      kind: 'result',
      text: 'first result',
      status: 'completed',
      targetLaneIds: ['leader'],
    })
    expect(firstResultActivity?.from).toBe(firstReplyId)
    expect(secondResultActivity?.from).toBe(secondReplyId)
  })

  it('delivers terminal outcomes onto the leader lane and redacts completed file deliveries', async () => {
    const rootId = randomUUID()
    const childId = randomUUID()
    const runId = randomUUID()
    const db = chatDatabase()

    startSession({
      id: rootId,
      containerId: defaultChatContainerId,
      squadId: 'dev-team',
      model: { providerId: 'test', modelId: 'm' },
      effort: 'off',
      prompt: 'ship feature',
      runId: randomUUID(),
      owner,
      replyId: randomUUID(),
    })
    startSession({
      id: childId,
      containerId: defaultChatContainerId,
      parentSessionId: rootId,
      agentId: 'worker',
      subagentName: 'Worker',
      title: 'Implement patch',
      model: { providerId: 'test', modelId: 'm' },
      effort: 'off',
      prompt: 'review change',
      runId: randomUUID(),
      owner,
      replyId: runId,
    })

    db.prepare(
      'update messages set created_at = ?, parts = ?, duration_ms = ?, finished = 1 where id = ?',
    ).run(
      '2026-01-01T00:00:01.000Z',
      JSON.stringify([{ id: 'p1', type: 'text', text: 'done' }]),
      30_000,
      runId,
    )

    children = [
      {
        id: childId,
        parentSessionId: rootId,
        agentId: 'worker',
        agentName: 'Worker',
        model: { providerId: 'test', modelId: 'm' },
        title: 'Implement patch',
        createdAt: '2026-01-01T00:00:00.500Z',
        updatedAt: '2026-01-01T00:00:31.000Z',
        runStatus: 'done',
        running: false,
        waiting: null,
        messageCount: 1,
      },
    ]

    const dispatch = postSharedBoard(rootId, {
      authorSessionId: rootId,
      authorAgentId: 'architect',
      authorName: 'Architect',
      kind: 'dispatch',
      body: 'Implement the fix',
      threadId: childId,
      targetAgentId: 'worker',
    })
    const delivered = postSharedBoard(rootId, {
      authorSessionId: childId,
      authorAgentId: 'worker',
      authorName: 'Worker',
      kind: 'result',
      body: 'Changed a.ts and b.ts',
      threadId: childId,
      replyToSeq: dispatch.seq,
      outcome: 'completed',
      files: ['a.ts', 'b.ts'],
    })
    const failed = postSharedBoard(rootId, {
      authorSessionId: childId,
      authorAgentId: 'worker',
      authorName: 'Worker',
      kind: 'error',
      body: 'Build failed',
      threadId: childId,
      replyToSeq: dispatch.seq,
    })
    const aborted = postSharedBoard(rootId, {
      authorSessionId: childId,
      authorAgentId: 'worker',
      authorName: 'Worker',
      kind: 'update',
      body: '@leader stopped while running',
      mentions: ['leader'],
      threadId: childId,
      replyToSeq: dispatch.seq,
      outcome: 'aborted',
    })
    const untouched = postSharedBoard(rootId, {
      authorSessionId: childId,
      authorAgentId: 'worker',
      authorName: 'Worker',
      kind: 'result',
      body: 'Nothing to change',
      threadId: childId,
      replyToSeq: dispatch.seq,
      outcome: 'completed',
      files: [],
    })
    const unsourced = postSharedBoard(rootId, {
      authorSessionId: childId,
      authorAgentId: 'worker',
      authorName: 'Worker',
      kind: 'result',
      body: 'Unsourced report',
      outcome: 'completed',
      files: ['x.ts'],
    })

    const timeline = await buildSubagentTimeline(rootId)
    const deliveredActivity = timeline.activities.find((entry) => entry.id === delivered.id)
    const untouchedActivity = timeline.activities.find((entry) => entry.id === untouched.id)
    const failedActivity = timeline.activities.find((entry) => entry.id === failed.id)
    const abortedActivity = timeline.activities.find((entry) => entry.id === aborted.id)
    const unsourcedActivity = timeline.activities.find((entry) => entry.id === unsourced.id)

    expect(deliveredActivity).toMatchObject({
      laneId: 'leader',
      authorLaneId: 'member:worker',
      sessionId: childId,
      kind: 'result',
      text: '',
      files: ['a.ts', 'b.ts'],
      status: 'completed',
      targetLaneIds: ['leader'],
      from: runId,
    })
    expect(untouchedActivity).toMatchObject({
      laneId: 'leader',
      authorLaneId: 'member:worker',
      kind: 'result',
      text: '',
      files: [],
      status: 'completed',
      targetLaneIds: ['leader'],
      from: runId,
    })
    expect(failedActivity).toMatchObject({
      laneId: 'leader',
      authorLaneId: 'member:worker',
      kind: 'error',
      text: 'Build failed',
      status: 'error',
      targetLaneIds: ['leader'],
      from: runId,
    })
    expect(failedActivity?.files).toBeUndefined()
    expect(abortedActivity).toMatchObject({
      laneId: 'leader',
      authorLaneId: 'member:worker',
      sessionId: childId,
      kind: 'aborted',
      text: '@leader stopped while running',
      status: 'interrupted',
      targetLaneIds: ['leader'],
      from: runId,
    })
    expect(abortedActivity?.files).toBeUndefined()
    expect(unsourcedActivity).toMatchObject({
      laneId: 'member:worker',
      kind: 'result',
      text: 'Unsourced report',
      status: 'completed',
      targetLaneIds: ['leader'],
    })
    expect(unsourcedActivity?.authorLaneId).toBeUndefined()
    expect(unsourcedActivity?.files).toBeUndefined()
    expect(unsourcedActivity?.from).toBeUndefined()
  })

  it('keeps the full body when a completed result has no child run with content', async () => {
    const rootId = randomUUID()

    startSession({
      id: rootId,
      containerId: defaultChatContainerId,
      squadId: 'dev-team',
      model: { providerId: 'test', modelId: 'm' },
      effort: 'off',
      prompt: 'ship feature',
      runId: randomUUID(),
      owner,
      replyId: randomUUID(),
    })

    const dispatch = postSharedBoard(rootId, {
      authorSessionId: rootId,
      authorAgentId: 'architect',
      authorName: 'Architect',
      kind: 'dispatch',
      body: 'Implement the fix',
      targetAgentId: 'worker',
    })
    const result = postSharedBoard(rootId, {
      authorSessionId: randomUUID(),
      authorAgentId: 'worker',
      authorName: 'Worker',
      kind: 'result',
      body: 'Full worker reply',
      replyToSeq: dispatch.seq,
      outcome: 'completed',
      files: ['a.ts'],
    })

    const timeline = await buildSubagentTimeline(rootId)
    const resultActivity = timeline.activities.find((entry) => entry.id === result.id)

    expect(resultActivity).toMatchObject({
      laneId: 'leader',
      authorLaneId: 'member:worker',
      kind: 'result',
      text: 'Full worker reply',
      status: 'completed',
      targetLaneIds: ['leader'],
      from: `${dispatch.id}:work`,
    })
    expect(resultActivity?.sessionId).toBeUndefined()
    expect(resultActivity?.files).toBeUndefined()
  })

  it('ends a dispatch with an aborted update even when its work fell back to a stub span', async () => {
    const rootId = randomUUID()

    startSession({
      id: rootId,
      containerId: defaultChatContainerId,
      squadId: 'dev-team',
      model: { providerId: 'test', modelId: 'm' },
      effort: 'off',
      prompt: 'ship feature',
      runId: randomUUID(),
      owner,
      replyId: randomUUID(),
    })

    const dispatch = postSharedBoard(rootId, {
      authorSessionId: rootId,
      authorAgentId: 'architect',
      authorName: 'Architect',
      kind: 'dispatch',
      body: 'Implement the fix',
      targetAgentId: 'worker',
    })
    const aborted = postSharedBoard(rootId, {
      authorSessionId: randomUUID(),
      authorAgentId: 'worker',
      authorName: 'Worker',
      kind: 'update',
      body: '@leader stopped while running',
      mentions: ['leader'],
      replyToSeq: dispatch.seq,
      outcome: 'aborted',
    })

    const timeline = await buildSubagentTimeline(rootId)
    const dispatchActivity = timeline.activities.find((entry) => entry.id === dispatch.id)
    const workActivity = timeline.activities.find((entry) => entry.id === `${dispatch.id}:work`)
    const abortedActivity = timeline.activities.find((entry) => entry.id === aborted.id)

    expect(dispatchActivity?.status).toBe('interrupted')
    expect(workActivity).toMatchObject({
      laneId: 'member:worker',
      kind: 'task',
      status: 'interrupted',
      endedAt: aborted.createdAt,
      from: dispatch.id,
    })
    expect(abortedActivity).toMatchObject({
      laneId: 'leader',
      authorLaneId: 'member:worker',
      kind: 'aborted',
      text: '@leader stopped while running',
      status: 'interrupted',
      targetLaneIds: ['leader'],
      from: `${dispatch.id}:work`,
    })
    expect(abortedActivity?.sessionId).toBeUndefined()
  })
})
