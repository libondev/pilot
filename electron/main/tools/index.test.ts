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

const { agentToolSnapshot, resolveTools, toolReplayOf } = await import('./index.js')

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
    const first = resolveTools(host, { modes: { read: 'always', mcp_paint: 'lazy' } })
    const loaded: string[] = []

    expect(await search(first, 'paint')).toContain('mcp_paint')

    const frozen = first.names

    // The rolled-back transcript no longer carries the `toolsAdded` message, so nothing is loaded
    const afterRollback = resolveTools(host, {
      frozen,
      loaded,
      modes: { read: 'always', mcp_paint: 'lazy' },
    })

    expect(afterRollback.deferred.map((tool) => tool.name)).toContain('mcp_paint')
    expect(await search(afterRollback, 'paint')).toContain('mcp_paint')
  })

  it('adds tool_search to a frozen conversation that needs it', () => {
    const frozen = resolveTools(host, {
      frozen: ['read'],
      modes: { read: 'always', mcp_paint: 'lazy' },
    })

    expect(frozen.names).toEqual(['read'])
    expect(frozen.additions.map((tool) => tool.name)).toEqual(['tool_search'])
    expect(frozen.deferred.map((tool) => tool.name)).toContain('mcp_paint')
    expect(frozen.available.has('tool_search')).toBe(true)
  })

  it('declares tool_search on a fresh conversation even when every tool is always', () => {
    const fresh = resolveTools(host, { modes: { read: 'always', mcp_paint: 'off' } })

    expect(fresh.tools.map((tool) => tool.name)).toEqual(['read', 'tool_search'])
    expect(fresh.additions).toEqual([])
    expect(fresh.unavailable).toEqual([])
  })

  it('omits tool_search for explicit allowlists without lazy tools or MCP patterns', () => {
    const closed = resolveTools(host, {
      allow: ['read'],
      modes: { read: 'always', mcp_paint: 'off' },
    })

    expect(closed.tools.map((tool) => tool.name)).toEqual(['read'])
    expect(closed.additions).toEqual([])
  })

  it('includes tool_search for explicit allowlists with lazy tools or enabled MCP patterns', () => {
    const withLazy = resolveTools(host, {
      allow: ['read', 'mcp_paint'],
      modes: { read: 'always', mcp_paint: 'lazy' },
    })
    const withPattern = resolveTools(host, {
      allow: ['read', 'mcp__*'],
      modes: { read: 'always', 'mcp__*': 'lazy' },
    })

    expect(withLazy.tools.map((tool) => tool.name)).toEqual(['read', 'tool_search'])
    expect(withPattern.tools.map((tool) => tool.name)).toEqual(['read', 'tool_search'])
  })

  it('announces tool_search via additions when a frozen allowlist later gains a lazy tool', () => {
    const next = resolveTools(host, {
      frozen: ['read'],
      allow: ['read', 'mcp_paint'],
      modes: { read: 'always', mcp_paint: 'lazy' },
    })

    expect(next.names).toEqual(['read'])
    expect(next.additions.map((tool) => tool.name)).toEqual(['tool_search'])
    expect(next.deferred.map((tool) => tool.name)).toContain('mcp_paint')
  })

  it('announces an always tool enabled after the list froze without widening it', () => {
    const fresh = resolveTools(host, { modes: { read: 'always', mcp_paint: 'off' } })
    const frozen = fresh.names
    const next = resolveTools(host, { frozen, modes: { read: 'always', mcp_paint: 'always' } })

    expect(next.names).toEqual(frozen)
    expect(next.additions.map((tool) => tool.name)).toEqual(['mcp_paint'])
    expect(next.deferred).toEqual([])
    expect(next.available.has('mcp_paint')).toBe(true)
  })

  it('reports declared tools that are no longer available', () => {
    const fresh = resolveTools(host, { modes: { read: 'always', mcp_paint: 'off' } })
    const frozen = fresh.names
    const disabled = resolveTools(host, { frozen, modes: { read: 'off', mcp_paint: 'off' } })

    expect(disabled.unavailable).toEqual(['read'])
    expect(disabled.additions).toEqual([])

    const reenabled = resolveTools(host, { frozen, modes: { read: 'always', mcp_paint: 'off' } })

    expect(reenabled.unavailable).toEqual([])
  })

  it('reports a loaded tool that is disabled after it was declared', () => {
    const fresh = resolveTools(host, { modes: { read: 'always', mcp_paint: 'off' } })
    const next = resolveTools(host, {
      frozen: fresh.names,
      loaded: ['mcp_paint'],
      modes: { read: 'always', mcp_paint: 'off' },
    })

    expect(next.unavailable).toContain('mcp_paint')
  })

  it('keeps a tool declared by the transcript loaded and out of the searchable pool', async () => {
    const first = resolveTools(host, { modes: { read: 'always', mcp_paint: 'lazy' } })
    const frozen = first.names

    const next = resolveTools(host, {
      frozen,
      loaded: ['mcp_paint'],
      modes: { read: 'always', mcp_paint: 'lazy' },
    })

    expect(next.deferred.map((tool) => tool.name)).not.toContain('mcp_paint')
    expect(next.available.has('mcp_paint')).toBe(true)
    expect(next.names).not.toContain('mcp_paint')
    expect(await search(next, 'paint')).toBe('No matching tools found.')
  })

  it('keeps an excluded tool out of the frozen list until a later turn adds it through the transcript', () => {
    const delegateModule: ToolModule = {
      name: 'delegate',
      group: 'chat',
      defaultMode: 'always',
      create: () =>
        ({
          name: 'delegate',
          label: 'delegate',
          description: 'Delegate work',
          parameters: { type: 'object', properties: {} },
          execute: async () => ({ content: [], details: {} }),
        }) as never,
    }
    modules.push(delegateModule)

    try {
      const first = resolveTools(host, {
        exclude: ['delegate'],
        modes: { read: 'always', mcp_paint: 'off' },
      })

      expect(first.names).not.toContain('delegate')
      expect(first.additions).toEqual([])

      const next = resolveTools(host, {
        frozen: first.names,
        modes: { read: 'always', mcp_paint: 'off' },
      })

      expect(next.names).toEqual(first.names)
      expect(next.additions.map((tool) => tool.name)).toEqual(['delegate'])
      expect(next.available.has('delegate')).toBe(true)
    } finally {
      modules.pop()
    }
  })

  it('keeps script-only tools out of model declarations and tool_search while staying available', async () => {
    const scriptTool: ToolModule = {
      name: 'script_only',
      group: 'chat',
      defaultMode: 'always',
      callers: ['tools'],
      create: () =>
        ({
          name: 'script_only',
          label: 'script_only',
          description: 'Only callable from codemode scripts',
          parameters: { type: 'object', properties: {} },
          callers: ['tools'],
          execute: async () => ({ content: [], details: {} }),
        }) as never,
    }
    modules.push(scriptTool)

    try {
      const toolset = resolveTools(host, {
        modes: { read: 'always', mcp_paint: 'lazy', script_only: 'always' },
      })

      expect(toolset.names).not.toContain('script_only')
      expect(toolset.deferred.map((tool) => tool.name)).not.toContain('script_only')
      expect(toolset.available.has('script_only')).toBe(true)
      expect(await search(toolset, 'script_only')).toBe('No matching tools found.')
    } finally {
      modules.pop()
    }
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

describe('agentToolSnapshot', () => {
  it('enables companion subagent with the same mode when delegate is enabled', () => {
    const snapshot = agentToolSnapshot({
      tools: { delegate: 'lazy' },
      skillScope: 'inherit',
      skillNames: [],
      instructionScope: 'inherit',
    })

    expect(snapshot.modes.delegate).toBe('lazy')
    expect(snapshot.modes.subagent).toBe('lazy')
    expect(snapshot.allow).toContain('subagent')

    const explicitOff = agentToolSnapshot({
      tools: { delegate: 'always', subagent: 'off' },
      skillScope: 'inherit',
      skillNames: [],
      instructionScope: 'inherit',
    })

    expect(explicitOff.modes.delegate).toBe('always')
    expect(explicitOff.modes.subagent).toBe('off')
  })
})
