import type { ToolHost, ToolModule, Toolset } from './types.js'
import { describe, expect, it, vi } from 'vite-plus/test'

const modules = vi.hoisted((): ToolModule[] => {
  const toolOf = (name: string, description: string) => ({
    name,
    label: name,
    description,
    parameters: { type: 'object', properties: {} },
    execute: async () => ({ content: [], details: {} }),
  })

  return [
    {
      name: 'read',
      group: 'chat',
      defaultMode: 'always',
      replay: 'safe',
      create: () => toolOf('read', 'Read a file') as never,
    },
    {
      name: 'mcp_paint',
      group: 'mcp',
      defaultMode: 'lazy',
      create: () => toolOf('mcp_paint', 'Paint a shape with the lazy MCP server') as never,
    },
  ]
})

vi.mock('electron', () => ({ ipcMain: { handle: () => undefined } }))
vi.mock('../settings-store.js', () => ({ currentSettings: () => ({}) }))
vi.mock('./registry.js', () => ({ toolModules: () => modules }))

const { resolveTools, toolReplayOf } = await import('./index.js')

const host = {
  cwd: 'E:/tmp',
  resolvePath: (path: string) => path,
  roots: [],
  notify: () => undefined,
  ask: async () => {
    throw new Error('no question')
  },
  setTodos: () => undefined,
} as unknown as ToolHost

const search = async (toolset: Toolset, query: string) => {
  const tool = toolset.tools.find((entry) => entry.name === 'tool_search')

  expect(tool).toBeDefined()

  const result = await tool?.execute('call', { query })
  const content = (result?.content ?? []) as { type: string; text?: string }[]

  return content
    .flatMap((block) => (block.type === 'text' && block.text ? [block.text] : []))
    .join('\n')
}

describe('resolveTools', () => {
  it('finds a lazy tool again after a rollback drops its declaration from the transcript', async () => {
    const first = resolveTools(host, {})
    const loaded: string[] = []

    expect(await search(first, 'paint')).toContain('mcp_paint')

    const frozen = first.names

    // The rolled-back transcript no longer carries the `toolsAdded` message, so nothing is loaded
    const afterRollback = resolveTools(host, { frozen, loaded })

    expect(afterRollback.deferred.map((tool) => tool.name)).toContain('mcp_paint')
    expect(await search(afterRollback, 'paint')).toContain('mcp_paint')
  })

  it('keeps a tool declared by the transcript loaded and out of the searchable pool', async () => {
    const first = resolveTools(host, {})
    const frozen = first.names

    const next = resolveTools(host, { frozen, loaded: ['mcp_paint'] })

    expect(next.deferred.map((tool) => tool.name)).not.toContain('mcp_paint')
    expect(next.available.has('mcp_paint')).toBe(true)
    expect(next.names).not.toContain('mcp_paint')
    expect(await search(next, 'paint')).toBe('No matching tools found.')
  })
})

describe('toolReplayOf', () => {
  it('treats only declared read-only tools and tool_search as safe to run again', () => {
    expect(toolReplayOf('read')).toBe('safe')
    expect(toolReplayOf('tool_search')).toBe('safe')
    expect(toolReplayOf('mcp_paint')).toBe('unsafe')
    expect(toolReplayOf('unknown_tool')).toBe('unsafe')
  })
})
