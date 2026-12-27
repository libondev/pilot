import type { ChatContainer, ChatSessionSummary } from '../../../shared/chat/chat.js'
import { Node, parseHTML } from 'linkedom'
import { describe, expect, it } from 'vite-plus/test'
import {
  countSessionRefs,
  extractSessionRefs,
  fileMentionHtml,
  restorePromptHtml,
  searchMentionSessions,
} from './session-mentions.js'

Object.assign(globalThis, {
  Node,
  DOMParser: class {
    parseFromString(html: string) {
      return { body: parseHTML(`<html>${html}</html>`).document.body }
    }
  },
})

it('writes file chips with escaped paths', () => {
  expect(fileMentionHtml(['/src/a&b.ts'])).toBe(
    '<mention key="/src/a&amp;b.ts">/src/a&amp;b.ts</mention>',
  )
})

const idA = '11111111-1111-4111-8111-111111111111'
const idB = '22222222-2222-4222-8222-222222222222'
const idC = '33333333-3333-4333-8333-333333333333'
const idD = '44444444-4444-4444-8444-444444444444'

const containerMap = new Map<string, ChatContainer>([
  [
    'c-local',
    {
      id: 'c-local',
      kind: 'folder',
      name: 'pilot',
      roots: [],
      file: null,
      createdAt: '2026-01-01T00:00:00Z',
      available: true,
    },
  ],
  [
    'c-other',
    {
      id: 'c-other',
      kind: 'folder',
      name: 'docs',
      roots: [],
      file: null,
      createdAt: '2026-01-01T00:00:00Z',
      available: true,
    },
  ],
])

const session = (
  id: string,
  containerId: string,
  title: string,
  archived = false,
): ChatSessionSummary => ({
  id,
  containerId,
  title,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
  model: { providerId: 'test', modelId: 'test' },
  archived,
  runStatus: 'done',
  unread: false,
  running: false,
  waiting: null,
})

describe('extractSessionRefs', () => {
  it('extracts unique session chips and skips self or non-session mentions', () => {
    const html = [
      `<mention key="${idA}" data-kind="session">Auth Plan</mention>`,
      `<mention key="${idB}" data-kind="session">Self</mention>`,
      `<mention key="/src/app.ts" data-kind="file">/src/app.ts</mention>`,
      `<mention key="${idA}" data-kind="session">Auth Plan</mention>`,
    ].join(' ')

    expect(extractSessionRefs(html, idB)).toEqual([{ sessionId: idA, title: 'Auth Plan' }])
    expect(countSessionRefs(html, idB)).toBe(1)
  })

  it('counts unique session chips beyond the cap so the composer can warn', () => {
    const ids = [1, 2, 3, 4, 5, 6].map((n) => `11111111-1111-4111-8111-00000000000${n}`)
    const html = ids.map((id) => `<mention key="${id}" data-kind="session">S</mention>`).join(' ')

    expect(countSessionRefs(html)).toBe(6)
    expect(extractSessionRefs(html)).toHaveLength(5)
  })
})

describe('restorePromptHtml', () => {
  it('restores matching @title mentions as chips and prepends missing ones', () => {
    const restored = restorePromptHtml('Check @Auth <Plan> and continue', [
      { sessionId: idA, title: 'Auth <Plan>' },
      { sessionId: idC, title: 'MissingRef' },
    ])

    expect(restored).toContain(`<mention key="${idC}" data-kind="session">MissingRef</mention>`)
    expect(restored).toContain(
      `<mention key="${idA}" data-kind="session">Auth &lt;Plan&gt;</mention>`,
    )
    expect(restored).toContain('Check ')
    expect(restored).toContain(' and continue')
  })
})

describe('searchMentionSessions', () => {
  const list = [
    session(idA, 'c-other', 'Release Notes'),
    session(idB, 'c-local', 'Current Chat'),
    session(idC, 'c-local', 'Archived Research', true),
    session(idD, 'c-local', 'Refactor Plan'),
  ]

  it('excludes current and archived chats on empty query and prioritizes same workspace', () => {
    const result = searchMentionSessions({
      sessions: list,
      containers: containerMap,
      currentSessionId: idB,
      currentContainerId: 'c-local',
      query: '',
      untitled: 'Untitled',
      archivedLabel: 'Archived',
      containerLabel: (container) => container.name,
    })

    expect(result.map((entry) => entry.id)).toEqual([idD, idA])
    expect(result[0]?.description).toBe('pilot')
    expect(result[1]?.description).toBe('docs')
  })

  it('surfaces archived sessions when searching with a query', () => {
    const result = searchMentionSessions({
      sessions: list,
      containers: containerMap,
      currentSessionId: idB,
      currentContainerId: 'c-local',
      query: 'Archived',
      untitled: 'Untitled',
      archivedLabel: 'Archived',
      containerLabel: (container) => container.name,
    })

    expect(result.map((entry) => entry.id)).toEqual([idC])
    expect(result[0]?.description).toBe('pilot · Archived')
  })
})
