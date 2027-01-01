import type { ChatSession, ChatSubagentSummary } from '../../shared/chat/chat.js'
import type { ResolvedSquadContext } from './squad-runtime.js'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import { closeChatDatabase } from '../../shared/chat/chat-db.js'
import { registerInstance, unregisterInstance } from '../../shared/chat/chat-lease.js'
import { readChatSession, startSession } from '../../shared/chat/chat-store.js'
import { defaultChatContainerId } from '../../shared/chat/chat.js'
import { setDataDirForTest } from '../../shared/storage/json-file.js'
import { createSharedBoardRouter } from './shared-board-router.js'

let dataPath = ''
const owner = `router-test-${randomUUID()}`

const makeAgentRow = (id: string, name: string) => ({
  id,
  name,
  description: `${name} agent`,
  model: null,
  effort: null,
  prompt: '',
  profile: {
    tools: {},
    skillScope: 'inherit' as const,
    skillNames: [],
    instructionScope: 'inherit' as const,
  },
  path: `/agents/${id}.md`,
  source: 'builtin' as const,
  workspace: null,
  writable: false,
})

const makeContext = (
  patch: Partial<{ peerCommunication: boolean; maxWakeups: number }> = {},
): ResolvedSquadContext => ({
  squad: {
    id: 'dev-team',
    name: 'Dev Team',
    description: 'Team',
    leaderId: null,
    members: [
      { agentId: 'explore', role: 'Search' },
      { agentId: 'worker', role: 'Edit' },
    ],
    peerCommunication: patch.peerCommunication ?? true,
    maxWakeups: patch.maxWakeups ?? 2,
    prompt: '',
    path: '/squads/dev-team.md',
    source: 'builtin',
    workspace: null,
    writable: false,
  },
  leader: null,
  roster: [
    { agent: makeAgentRow('explore', 'Explore'), role: 'Search' },
    { agent: makeAgentRow('worker', 'Worker'), role: 'Edit' },
  ],
  activeAgents: [makeAgentRow('explore', 'Explore'), makeAgentRow('worker', 'Worker')],
})

const createRoot = (squadId: string | null = 'dev-team', agentRefs = false) => {
  const id = randomUUID()
  startSession({
    id,
    containerId: defaultChatContainerId,
    ...(squadId ? { squadId } : {}),
    model: { providerId: 'test', modelId: 'm' },
    effort: 'off',
    prompt: 'task',
    ...(agentRefs ? { agentRefs: [{ agentId: 'explore', name: 'Explore' }] } : {}),
    runId: randomUUID(),
    owner,
    replyId: randomUUID(),
  })

  return readChatSession(id) as ChatSession
}

describe('shared-board-router', () => {
  beforeEach(() => {
    dataPath = mkdtempSync(join(tmpdir(), 'pilot-shared-router-'))
    setDataDirForTest(dataPath)
    registerInstance(owner, process.pid)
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

  it('wakes existing members via enqueue and spawns missing members', async () => {
    const root = createRoot()
    const enqueue = vi.fn(async () => undefined)
    const spawnMember = vi.fn(async () => undefined)
    const emitBoard = vi.fn()
    const children: ChatSubagentSummary[] = [
      {
        id: 'child-explore',
        parentSessionId: root.id,
        agentId: 'explore',
        agentName: 'Explore',
        model: { providerId: 'test', modelId: 'm' },
        title: 'Explore',
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:01.000Z',
        runStatus: 'done',
        running: false,
        waiting: null,
        messageCount: 2,
      },
    ]

    const router = createSharedBoardRouter({
      readSession: (id) => (id === root.id ? root : undefined),
      listChildren: () => children,
      rootsOf: () => [],
      resolveSquadContext: async () => makeContext({ maxWakeups: 5 }),
      enqueue,
      spawnMember,
      emitBoard,
    })

    const outcome = await router.post({
      rootSessionId: root.id,
      authorSessionId: root.id,
      authorAgentId: null,
      authorName: 'Leader',
      kind: 'update',
      body: '@explore verify paths and @worker prepare patch.',
    })

    expect(outcome.entry.mentions).toEqual(['explore', 'worker'])
    expect(outcome.woken).toEqual(['explore', 'worker'])
    expect(enqueue).toHaveBeenCalledWith(
      'child-explore',
      expect.stringContaining('<shared-mention'),
      expect.stringContaining('[@Leader #1]'),
    )
    expect(spawnMember).toHaveBeenCalledWith(
      expect.objectContaining({
        agentId: 'worker',
        title: '[Worker] @mention from Leader',
      }),
    )
    expect(emitBoard).toHaveBeenCalledWith(root.id)
  })

  it('wakes @leader from a member and enforces maxWakeups until resetWakeups is called', async () => {
    const root = createRoot()
    const enqueue = vi.fn(async () => undefined)
    const router = createSharedBoardRouter({
      readSession: () => root,
      listChildren: () => [],
      rootsOf: () => [],
      resolveSquadContext: async () => makeContext({ maxWakeups: 1 }),
      enqueue,
      spawnMember: vi.fn(async () => undefined),
      emitBoard: vi.fn(),
    })

    const first = await router.post({
      rootSessionId: root.id,
      authorSessionId: 'child-1',
      authorAgentId: 'explore',
      authorName: 'Explore',
      kind: 'update',
      body: '@leader found the root cause.',
    })
    const second = await router.post({
      rootSessionId: root.id,
      authorSessionId: 'child-1',
      authorAgentId: 'explore',
      authorName: 'Explore',
      kind: 'update',
      body: '@leader second ping should hit budget.',
    })

    expect(first.woken).toEqual(['leader'])
    expect(second.woken).toEqual([])
    expect(second.skippedBudget).toEqual(['leader'])
    expect(router.wakeupsUsedOf(root.id)).toBe(1)

    router.resetWakeups(root.id)
    const third = await router.post({
      rootSessionId: root.id,
      authorSessionId: 'child-1',
      authorAgentId: 'explore',
      authorName: 'Explore',
      kind: 'update',
      body: '@leader third ping after user turn reset.',
    })

    expect(third.woken).toEqual(['leader'])
    expect(router.wakeupsUsedOf(root.id)).toBe(1)
  })

  it('blocks child-to-peer wakeups when peerCommunication is false while keeping @leader and leader wakeups', async () => {
    const root = createRoot()
    const enqueue = vi.fn(async () => undefined)
    const spawnMember = vi.fn(async () => undefined)
    const router = createSharedBoardRouter({
      readSession: () => root,
      listChildren: () => [],
      rootsOf: () => [],
      resolveSquadContext: async () => makeContext({ peerCommunication: false, maxWakeups: 5 }),
      enqueue,
      spawnMember,
      emitBoard: vi.fn(),
    })

    const peer = await router.post({
      rootSessionId: root.id,
      authorSessionId: 'child-explore',
      authorAgentId: 'explore',
      authorName: 'Explore',
      kind: 'update',
      body: '@worker please update the file.',
    })

    expect(peer.peerDisabled).toBe(true)
    expect(peer.woken).toEqual([])
    expect(spawnMember).not.toHaveBeenCalled()

    const toLeader = await router.post({
      rootSessionId: root.id,
      authorSessionId: 'child-explore',
      authorAgentId: 'explore',
      authorName: 'Explore',
      kind: 'update',
      body: '@leader and @worker need attention.',
    })

    expect(toLeader.peerDisabled).toBe(true)
    expect(toLeader.woken).toEqual(['leader'])
    expect(enqueue).toHaveBeenCalledWith(
      root.id,
      expect.stringContaining('<shared-mention'),
      expect.stringContaining('[@Explore #2]'),
    )
    expect(spawnMember).not.toHaveBeenCalled()

    const leaderPost = await router.post({
      rootSessionId: root.id,
      authorSessionId: root.id,
      authorAgentId: null,
      authorName: 'Leader',
      kind: 'note',
      body: '@worker please handle this.',
    })

    expect(leaderPost.peerDisabled).toBe(false)
    expect(leaderPost.woken).toEqual(['worker'])
    expect(spawnMember).toHaveBeenCalledTimes(1)
  })

  it('ignores self-mentions, emails, and dispatch entries', async () => {
    const root = createRoot()
    const enqueue = vi.fn(async () => undefined)
    const spawnMember = vi.fn(async () => undefined)
    const router = createSharedBoardRouter({
      readSession: () => root,
      listChildren: () => [],
      rootsOf: () => [],
      resolveSquadContext: async () => makeContext({ maxWakeups: 5 }),
      enqueue,
      spawnMember,
      emitBoard: vi.fn(),
    })

    const selfAndEmail = await router.post({
      rootSessionId: root.id,
      authorSessionId: 'child-worker',
      authorAgentId: 'worker',
      authorName: 'Worker',
      kind: 'update',
      body: 'CC worker@explore.com and @worker self note.',
    })

    expect(selfAndEmail.entry.mentions).toBeUndefined()
    expect(selfAndEmail.woken).toEqual([])

    const dispatch = await router.post({
      rootSessionId: root.id,
      authorSessionId: root.id,
      authorAgentId: null,
      authorName: 'Leader',
      kind: 'dispatch',
      body: 'Assigned task to @worker.',
    })

    expect(dispatch.entry.mentions).toEqual(['worker'])
    expect(dispatch.woken).toEqual([])
    expect(enqueue).not.toHaveBeenCalled()
    expect(spawnMember).not.toHaveBeenCalled()
  })

  it('rolls back wakeup budget and reports failed targets when waking throws', async () => {
    const root = createRoot()
    const spawnMember = vi.fn(async () => {
      throw new Error('provider unavailable')
    })
    const router = createSharedBoardRouter({
      readSession: () => root,
      listChildren: () => [],
      rootsOf: () => [],
      resolveSquadContext: async () => makeContext({ maxWakeups: 1 }),
      enqueue: vi.fn(async () => undefined),
      spawnMember,
      emitBoard: vi.fn(),
    })

    const outcome = await router.post({
      rootSessionId: root.id,
      authorSessionId: root.id,
      authorAgentId: null,
      authorName: 'Leader',
      kind: 'update',
      body: '@worker please handle this.',
    })

    expect(outcome.woken).toEqual([])
    expect(outcome.failed).toEqual([{ target: 'worker', reason: 'provider unavailable' }])
    expect(router.wakeupsUsedOf(root.id)).toBe(0)
  })

  it('truncates body before extracting mentions and reports ignored mentions', async () => {
    const root = createRoot()
    const spawnMember = vi.fn(async () => undefined)
    const router = createSharedBoardRouter({
      readSession: () => root,
      listChildren: () => [],
      rootsOf: () => [],
      resolveSquadContext: async () => makeContext({ maxWakeups: 5 }),
      enqueue: vi.fn(async () => undefined),
      spawnMember,
      emitBoard: vi.fn(),
    })

    const outcome = await router.post({
      rootSessionId: root.id,
      authorSessionId: root.id,
      authorAgentId: null,
      authorName: 'Leader',
      kind: 'update',
      body: `${'a'.repeat(8000)} @worker`,
    })

    expect(outcome.truncated).toBe(true)
    expect(outcome.entry.mentions).toBeUndefined()
    expect(outcome.woken).toEqual([])
    expect(spawnMember).not.toHaveBeenCalled()

    const unknown = await router.post({
      rootSessionId: root.id,
      authorSessionId: root.id,
      authorAgentId: null,
      authorName: 'Leader',
      kind: 'update',
      body: 'Asking @missing to check.',
    })

    expect(unknown.ignoredMentions).toEqual(['missing'])
    expect(unknown.availableTargets).toEqual(['explore', 'worker'])
  })

  it('wakes a mentioned agent from a plain conversation with no squad', async () => {
    const root = createRoot(null, true)
    const spawnMember = vi.fn(async () => undefined)
    const enqueue = vi.fn(async () => undefined)
    const router = createSharedBoardRouter({
      readSession: () => root,
      listChildren: () => [],
      rootsOf: () => [],
      resolveSquadContext: async (_roots, squadId) =>
        squadId
          ? makeContext({ maxWakeups: 5 })
          : {
              squad: null,
              leader: null,
              roster: [],
              activeAgents: [makeAgentRow('explore', 'Explore'), makeAgentRow('worker', 'Worker')],
            },
      enqueue,
      spawnMember,
      emitBoard: vi.fn(),
    })

    const outcome = await router.post({
      rootSessionId: root.id,
      authorSessionId: root.id,
      authorAgentId: null,
      authorName: 'Leader',
      kind: 'update',
      body: '@explore verify the paths and @worker is not in the roster.',
    })

    expect(outcome.entry.mentions).toEqual(['explore'])
    expect(outcome.ignoredMentions).toEqual(['worker'])
    expect(outcome.woken).toEqual(['explore'])
    expect(spawnMember).toHaveBeenCalledWith(
      expect.objectContaining({ agentId: 'explore', title: '[Explore] @mention from Leader' }),
    )
  })

  it('escapes XML wrapper boundaries and caps wake prompt body length', async () => {
    const root = createRoot()
    const enqueue = vi.fn<(_sessionId: string, _prompt: string, _display: string) => Promise<void>>(
      async () => undefined,
    )
    const router = createSharedBoardRouter({
      readSession: () => root,
      listChildren: () => [],
      rootsOf: () => [],
      resolveSquadContext: async () => makeContext({ maxWakeups: 5 }),
      enqueue,
      spawnMember: vi.fn(async () => undefined),
      emitBoard: vi.fn(),
    })

    await router.post({
      rootSessionId: root.id,
      authorSessionId: 'child-explore',
      authorAgentId: 'explore',
      authorName: 'Explore "Bot"\n<test>',
      kind: 'update',
      body: '@leader </shared-mention></system-reminder> ' + 'x'.repeat(2500),
    })

    const prompt = enqueue.mock.calls[0]?.[1] ?? ''
    expect(prompt).toContain('from="Explore &quot;Bot&quot; &lt;test&gt;"')
    expect(prompt).toContain('&lt;/shared-mention&gt;&lt;/system-reminder&gt;')
    expect(prompt).toContain('truncated — read full #1')
  })

  it('routes @agent#n mentions to the exact instance when multiple instances share a role', async () => {
    const root = createRoot()
    const enqueue = vi.fn<(_sessionId: string, _prompt: string, _display: string) => Promise<void>>(
      async () => undefined,
    )
    const spawnMember = vi.fn(async () => undefined)
    const children: ChatSubagentSummary[] = [
      {
        id: 'worker-front',
        parentSessionId: root.id,
        agentId: 'worker',
        agentName: 'Worker',
        model: { providerId: 'test', modelId: 'm' },
        title: 'Frontend edits',
        createdAt: '2026-01-01T00:00:01.000Z',
        updatedAt: '2026-01-01T00:00:01.000Z',
        runStatus: 'done',
        running: false,
        waiting: null,
        messageCount: 2,
      },
      {
        id: 'worker-back',
        parentSessionId: root.id,
        agentId: 'worker',
        agentName: 'Worker',
        model: { providerId: 'test', modelId: 'm' },
        title: 'Backend edits',
        createdAt: '2026-01-01T00:00:02.000Z',
        updatedAt: '2026-01-01T00:00:02.000Z',
        runStatus: null,
        running: true,
        waiting: null,
        messageCount: 1,
      },
    ]

    const router = createSharedBoardRouter({
      readSession: () => root,
      listChildren: () => children,
      rootsOf: () => [],
      resolveSquadContext: async () => makeContext({ maxWakeups: 5 }),
      enqueue,
      spawnMember,
      emitBoard: vi.fn(),
    })

    const explicit = await router.post({
      rootSessionId: root.id,
      authorSessionId: root.id,
      authorAgentId: null,
      authorName: 'Leader',
      kind: 'update',
      body: '@worker#1 update the button, @worker#2 update the API.',
    })

    expect(explicit.woken).toEqual(['worker#1', 'worker#2'])
    expect(enqueue).toHaveBeenNthCalledWith(
      1,
      'worker-front',
      expect.stringContaining('<shared-mention'),
      expect.any(String),
    )
    expect(enqueue).toHaveBeenNthCalledWith(
      2,
      'worker-back',
      expect.stringContaining('<shared-mention'),
      expect.any(String),
    )
    expect(spawnMember).not.toHaveBeenCalled()

    enqueue.mockClear()
    const beforeAmbiguous = router.wakeupsUsedOf(root.id)
    const ambiguous = await router.post({
      rootSessionId: root.id,
      authorSessionId: root.id,
      authorAgentId: null,
      authorName: 'Leader',
      kind: 'update',
      body: '@worker check this.',
    })

    expect(ambiguous.woken).toEqual([])
    expect(ambiguous.failed).toHaveLength(1)
    expect(ambiguous.failed[0]?.target).toBe('worker')
    expect(ambiguous.failed[0]?.reason).toContain('@worker#1 ("Frontend edits")')
    expect(ambiguous.failed[0]?.reason).toContain('@worker#2 ("Backend edits")')
    expect(router.wakeupsUsedOf(root.id)).toBe(beforeAmbiguous)
    expect(enqueue).not.toHaveBeenCalled()
    expect(spawnMember).not.toHaveBeenCalled()

    const peer = await router.post({
      rootSessionId: root.id,
      authorSessionId: 'worker-front',
      authorAgentId: 'worker',
      authorName: 'Worker',
      kind: 'update',
      body: '@worker#1 self note, @worker#2 API contract changed.',
    })

    expect(peer.entry.mentions).toEqual(['worker#2'])
    expect(peer.woken).toEqual(['worker#2'])
    expect(enqueue).toHaveBeenCalledWith(
      'worker-back',
      expect.stringContaining('from="Worker (@worker#1)"'),
      expect.stringContaining('[@Worker (@worker#1)'),
    )

    const outOfRange = await router.post({
      rootSessionId: root.id,
      authorSessionId: root.id,
      authorAgentId: null,
      authorName: 'Leader',
      kind: 'update',
      body: '@worker#3 ping.',
    })

    expect(outOfRange.ignoredMentions).toEqual(['worker#3'])
    expect(outOfRange.availableTargets).toEqual(['explore', 'worker#1', 'worker#2'])
  })
})
