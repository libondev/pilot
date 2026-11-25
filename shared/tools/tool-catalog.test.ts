import { describe, expect, it } from 'vite-plus/test'
import {
  isMcpToolPattern,
  parseAgentToolSnapshot,
  toolAllowed,
  toolModeFor,
  toolPatternMatches,
} from './tool-catalog.js'

describe('parseAgentToolSnapshot', () => {
  it('reads the modes and the agent list', () => {
    expect(parseAgentToolSnapshot({ modes: { read: 'always' }, allow: ['read', 3] })).toEqual({
      modes: { read: 'always' },
      allow: ['read'],
    })
  })

  it('keeps a bare mode map and restricts nothing beyond it', () => {
    expect(parseAgentToolSnapshot({ read: 'always', bash: 'off' })).toEqual({
      modes: { read: 'always', bash: 'off' },
      allow: null,
    })
  })

  it('keeps an empty list, which means locked tools only', () => {
    expect(parseAgentToolSnapshot({ modes: {}, allow: [] })).toEqual({ modes: {}, allow: [] })
  })

  it('drops what it cannot read', () => {
    expect(parseAgentToolSnapshot(null)).toBeNull()
    expect(parseAgentToolSnapshot({})).toBeNull()
  })
})

describe('toolAllowed', () => {
  it('always allows a locked tool', () => {
    expect(toolAllowed({ name: 'read', locked: true }, [])).toBe(true)
  })

  it('allows every tool without a list', () => {
    expect(toolAllowed({ name: 'bash' }, null)).toBe(true)
    expect(toolAllowed({ name: 'bash' }, undefined)).toBe(true)
  })

  it('refuses a name outside the list', () => {
    expect(toolAllowed({ name: 'bash' }, ['read'])).toBe(false)
    expect(toolAllowed({ name: 'read' }, ['read'])).toBe(true)
  })

  it('matches MCP tools by pattern', () => {
    expect(toolAllowed({ name: 'mcp__github__create_issue' }, ['mcp__*'])).toBe(true)
    expect(toolAllowed({ name: 'mcp__github__create_issue' }, ['mcp__github__*'])).toBe(true)
    expect(toolAllowed({ name: 'mcp__gitlab__create_issue' }, ['mcp__github__*'])).toBe(false)
  })
})

describe('MCP tool patterns', () => {
  it('accepts only the MCP namespace', () => {
    expect(isMcpToolPattern('mcp__*')).toBe(true)
    expect(isMcpToolPattern('mcp__github__*')).toBe(true)
    expect(isMcpToolPattern('mcp__github__create_issue')).toBe(false)
    expect(isMcpToolPattern('bash*')).toBe(false)
    expect(isMcpToolPattern('*')).toBe(false)
  })

  it('matches a prefix only when the pattern ends in a star', () => {
    expect(toolPatternMatches('mcp__*', 'mcp__github__create_issue')).toBe(true)
    expect(toolPatternMatches('mcp__github__*', 'mcp__gitlab__create_issue')).toBe(false)
    expect(toolPatternMatches('read', 'read')).toBe(true)
  })

  it('prefers the exact mode, then the longest pattern', () => {
    const modes = {
      'mcp__*': 'lazy',
      'mcp__github__*': 'always',
      'mcp__github__read_file': 'off',
    } as const

    expect(toolModeFor(modes, 'mcp__github__read_file')).toBe('off')
    expect(toolModeFor(modes, 'mcp__github__create_issue')).toBe('always')
    expect(toolModeFor(modes, 'mcp__gitlab__create_issue')).toBe('lazy')
    expect(toolModeFor(modes, 'bash')).toBeUndefined()
  })

  it('keeps pattern modes in a frozen snapshot', () => {
    expect(
      parseAgentToolSnapshot({
        modes: { 'mcp__*': 'lazy', 'mcp__github__read_file': 'off' },
        allow: ['mcp__*', 'mcp__github__read_file'],
      }),
    ).toEqual({
      modes: { 'mcp__*': 'lazy', 'mcp__github__read_file': 'off' },
      allow: ['mcp__*', 'mcp__github__read_file'],
    })
  })
})
