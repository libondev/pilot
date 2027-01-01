import type { ChatSubagentSummary } from '../../../shared/chat/chat.js'
import { describe, expect, it } from 'vite-plus/test'
import { subagentStatusOf } from './subagent-status.js'

const summaryOf = (patch: Partial<ChatSubagentSummary>): ChatSubagentSummary => ({
  id: 'child-1',
  parentSessionId: 'parent-1',
  agentId: 'explore',
  agentName: 'Explore',
  model: { providerId: 'test', modelId: 'm' },
  title: 'Explore',
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  runStatus: null,
  running: false,
  waiting: null,
  messageCount: 1,
  ...patch,
})

describe('subagentStatusOf', () => {
  it('reports waiting above a live run', () => {
    expect(subagentStatusOf(summaryOf({ running: true, waiting: 'approval' }))).toBe('waiting')
  })

  it('reports a live run before the last recorded outcome', () => {
    expect(subagentStatusOf(summaryOf({ running: true, runStatus: 'error' }))).toBe('running')
  })

  it('falls back to the last run outcome when idle', () => {
    expect(subagentStatusOf(summaryOf({ runStatus: 'error' }))).toBe('error')
    expect(subagentStatusOf(summaryOf({ runStatus: 'interrupted' }))).toBe('interrupted')
    expect(subagentStatusOf(summaryOf({ runStatus: 'done' }))).toBe('done')
    expect(subagentStatusOf(summaryOf({ runStatus: null }))).toBe('done')
  })
})
