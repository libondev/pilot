import type { ChatSubagentSummary } from '../../../shared/chat/chat.js'
import { describe, expect, it } from 'vite-plus/test'
import { partitionSubagentHeader } from './subagent-header.js'

const makeChild = (
  id: string,
  agentName: string,
  title: string,
  updatedAt: string,
  overrides: Partial<ChatSubagentSummary> = {},
): ChatSubagentSummary => ({
  id,
  parentSessionId: 'parent',
  agentId: agentName.toLowerCase(),
  agentName,
  model: { providerId: 'openai', modelId: 'gpt-4o' },
  title,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt,
  runStatus: 'done',
  running: false,
  waiting: null,
  messageCount: 2,
  ...overrides,
})

describe('partitionSubagentHeader', () => {
  it('keeps every item inline and hides history when nothing is archived', () => {
    const items = [
      makeChild('c1', 'Worker', 'Running 1', '2026-01-01T00:01:00.000Z', { running: true }),
      makeChild('c2', 'Explore', 'Waiting 1', '2026-01-01T00:02:00.000Z', { waiting: 'approval' }),
    ]

    const result = partitionSubagentHeader(items, 'timeline')

    expect(result.collapsed).toBe(false)
    expect(result.inlineItems).toEqual(items)
    expect(result.archivedItems).toEqual([])
    expect(result.archivedOptions).toEqual([])
  })

  it('archives any unselected finished item and keeps only active items inline', () => {
    const oneDone = [
      makeChild('c1', 'Worker', 'Running 1', '2026-01-01T00:01:00.000Z', { running: true }),
      makeChild('c2', 'Worker', 'Done 1', '2026-01-01T00:02:00.000Z'),
    ]
    const failedAndInterrupted = [
      makeChild('c1', 'Worker', 'Error 1', '2026-01-01T00:01:00.000Z', { runStatus: 'error' }),
      makeChild('c2', 'Explore', 'Interrupted 1', '2026-01-01T00:02:00.000Z', {
        runStatus: 'interrupted',
      }),
      makeChild('c3', 'Worker', 'Active 1', '2026-01-01T00:03:00.000Z', { running: true }),
    ]

    const single = partitionSubagentHeader(oneDone, 'tasks')
    expect(single.collapsed).toBe(true)
    expect(single.inlineItems.map((item) => item.id)).toEqual(['c1'])
    expect(single.archivedItems.map((item) => item.id)).toEqual(['c2'])

    const failed = partitionSubagentHeader(failedAndInterrupted, 'timeline')
    expect(failed.collapsed).toBe(true)
    expect(failed.inlineItems.map((item) => item.id)).toEqual(['c3'])
    expect(failed.archivedItems.map((item) => item.id)).toEqual(['c2', 'c1'])
  })

  it('keeps the selected finished item inline and out of the history', () => {
    const items = [
      makeChild('c1', 'Worker', 'Done 1', '2026-01-01T00:01:00.000Z'),
      makeChild('c2', 'Worker', 'Done 2', '2026-01-01T00:02:00.000Z'),
      makeChild('c3', 'Worker', 'Active 1', '2026-01-01T00:03:00.000Z', { running: true }),
    ]

    const result = partitionSubagentHeader(items, 'c2')

    expect(result.collapsed).toBe(true)
    expect(result.inlineItems.map((item) => item.id)).toEqual(['c2', 'c3'])
    expect(result.archivedItems.map((item) => item.id)).toEqual(['c1'])
    expect(result.archivedOptions).toEqual([{ value: 'c1', label: 'Done 1' }])
  })

  it('hides history while the only finished item is selected and archives it after deselection', () => {
    const items = [
      makeChild('c1', 'Worker', 'Done 1', '2026-01-01T00:01:00.000Z'),
      makeChild('c2', 'Worker', 'Active 1', '2026-01-01T00:02:00.000Z', { running: true }),
    ]

    const selected = partitionSubagentHeader(items, 'c1')
    expect(selected.collapsed).toBe(false)
    expect(selected.inlineItems.map((item) => item.id)).toEqual(['c1', 'c2'])
    expect(selected.archivedItems).toEqual([])
    expect(selected.archivedOptions).toEqual([])

    const deselected = partitionSubagentHeader(items, 'timeline')
    expect(deselected.collapsed).toBe(true)
    expect(deselected.inlineItems.map((item) => item.id)).toEqual(['c2'])
    expect(deselected.archivedItems.map((item) => item.id)).toEqual(['c1'])
  })

  it('sorts archived items newest-first with later array order breaking ties', () => {
    const items = [
      makeChild('c1', 'Worker', 'Oldest', '2026-01-01T00:01:00.000Z'),
      makeChild('c2', 'Worker', 'Tie earlier', '2026-01-01T00:02:00.000Z'),
      makeChild('c3', 'Worker', 'Tie later', '2026-01-01T00:02:00.000Z'),
      makeChild('c4', 'Worker', 'Active', '2026-01-01T00:03:00.000Z', { running: true }),
    ]

    const result = partitionSubagentHeader(items, 'timeline')

    expect(result.collapsed).toBe(true)
    expect(result.inlineItems.map((item) => item.id)).toEqual(['c4'])
    expect(result.archivedItems.map((item) => item.id)).toEqual(['c3', 'c2', 'c1'])
    expect(result.archivedOptions).toEqual([
      { value: 'c3', label: 'Tie later' },
      { value: 'c2', label: 'Tie earlier' },
      { value: 'c1', label: 'Oldest' },
    ])
  })

  it('groups archived options by agentName when multiple roles exist', () => {
    const items = [
      makeChild('c1', 'Worker', 'Edit A', '2026-01-01T00:01:00.000Z'),
      makeChild('c2', 'Explore', 'Find B', '2026-01-01T00:02:00.000Z'),
      makeChild('c3', 'Worker', 'Edit C', '2026-01-01T00:03:00.000Z'),
      makeChild('c4', 'Explore', 'Find D', '2026-01-01T00:04:00.000Z', { running: true }),
    ]

    const result = partitionSubagentHeader(items, 'timeline')

    expect(result.collapsed).toBe(true)
    expect(result.inlineItems.map((item) => item.id)).toEqual(['c4'])
    expect(result.archivedOptions).toEqual([
      {
        type: 'group',
        label: 'Worker',
        options: [
          { value: 'c3', label: 'Edit C' },
          { value: 'c1', label: 'Edit A' },
        ],
      },
      {
        type: 'group',
        label: 'Explore',
        options: [{ value: 'c2', label: 'Find B' }],
      },
    ])
  })
})
