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
  it('does not collapse with two or fewer items or only one archived item', () => {
    const twoDone = [
      makeChild('c1', 'Worker', 'Task 1', '2026-01-01T00:01:00.000Z'),
      makeChild('c2', 'Worker', 'Task 2', '2026-01-01T00:02:00.000Z'),
    ]
    const mostlyActive = [
      makeChild('c1', 'Worker', 'Running 1', '2026-01-01T00:01:00.000Z', { running: true }),
      makeChild('c2', 'Explore', 'Waiting 1', '2026-01-01T00:02:00.000Z', { waiting: 'approval' }),
      makeChild('c3', 'Worker', 'Done 1', '2026-01-01T00:03:00.000Z'),
    ]

    expect(partitionSubagentHeader(twoDone, 'timeline')).toMatchObject({
      collapsed: false,
      inlineItems: twoDone,
    })
    expect(partitionSubagentHeader(mostlyActive, 'timeline')).toMatchObject({
      collapsed: false,
      inlineItems: mostlyActive,
    })
  })

  it('keeps active and selected archived items inline while sorting archived items newest-first', () => {
    const items = [
      makeChild('c1', 'Worker', 'Oldest', '2026-01-01T00:01:00.000Z'),
      makeChild('c2', 'Worker', 'Tie earlier', '2026-01-01T00:02:00.000Z'),
      makeChild('c3', 'Worker', 'Tie later', '2026-01-01T00:02:00.000Z'),
      makeChild('c4', 'Worker', 'Active', '2026-01-01T00:03:00.000Z', { running: true }),
    ]

    const result = partitionSubagentHeader(items, 'c1')

    expect(result.collapsed).toBe(true)
    expect(result.inlineItems.map((item) => item.id)).toEqual(['c1', 'c4'])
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
    ]

    const result = partitionSubagentHeader(items, 'timeline')

    expect(result.collapsed).toBe(true)
    expect(result.inlineItems).toEqual([])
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
