import type { Agent, AgentToolMode } from '../../shared/agents/profile.js'
import { describe, expect, it } from 'vite-plus/test'
import { parseAgentDocument, parseAgentInput, serializeAgentDocument } from './agents-file.js'

const agent = (tools: Record<string, AgentToolMode>, effort: Agent['effort'] = null): Agent => ({
  id: 'reviewer',
  name: 'Reviewer',
  description: '',
  model: null,
  effort,
  prompt: 'Only read.',
  profile: {
    tools,
    skillScope: 'inherit',
    skillNames: [],
    instructionScope: 'inherit',
  },
})

describe('agent tools frontmatter', () => {
  it('writes a plain list when every tool follows the global mode', () => {
    const text = serializeAgentDocument(agent({ read: 'inherit', bash: 'inherit' }))

    expect(text).toContain('tools:\n  - "read"\n  - "bash"')
  })

  it('writes a map when a tool has its own mode', () => {
    const text = serializeAgentDocument(agent({ bash: 'always' }))

    expect(text).toContain('tools:\n  bash: "always"')
  })

  it('reads a list and a map back', () => {
    const list = parseAgentDocument(serializeAgentDocument(agent({ read: 'inherit' })), 'a.md')
    const map = parseAgentDocument(serializeAgentDocument(agent({ bash: 'lazy' })), 'a.md')

    expect(list.agent.profile.tools).toEqual({ read: 'inherit' })
    expect(map.agent.profile.tools).toEqual({ bash: 'lazy' })
  })

  it('writes the isolated scopes as objects', () => {
    const text = serializeAgentDocument({
      ...agent({}),
      profile: {
        tools: {},
        skillScope: 'isolated',
        skillNames: ['review'],
        instructionScope: 'isolated',
      },
    })

    expect(text).toContain('instructions:\n  scope: "isolated"')
    expect(text).toContain('skills:\n  scope: "isolated"\n  names:\n    - "review"')
  })

  it('writes and reads MCP patterns and exclusions', () => {
    const text = serializeAgentDocument(agent({ 'mcp__*': 'lazy', mcp__github__read_file: 'off' }))

    expect(text).toContain('"mcp__*": "lazy"')
    expect(text).toContain('mcp__github__read_file: "off"')
    expect(parseAgentDocument(text, 'a.md').agent.profile.tools).toEqual({
      'mcp__*': 'lazy',
      mcp__github__read_file: 'off',
    })
  })

  it('gives a file with no tools key only the locked tools', () => {
    const parsed = parseAgentDocument('---\nid: a\nname: A\n---\n', 'a.md')

    expect(parsed.agent.profile.tools).toEqual({})
  })

  it('keeps the instruction and skill scopes independent', () => {
    const parsed = parseAgentDocument(
      '---\nid: a\nname: A\ninstructions:\n  scope: isolated\nskills:\n  scope: inherit\n---\n',
      'a.md',
    )

    expect(parsed.agent.profile.instructionScope).toBe('isolated')
    expect(parsed.agent.profile.skillScope).toBe('inherit')
  })

  it('keeps the instruction and skill scopes independent when the editor saves', () => {
    const parsed = parseAgentInput(
      { profile: { tools: {}, skillScope: 'inherit', instructionScope: 'isolated' } },
      'a.md',
    )

    expect(parsed.profile.instructionScope).toBe('isolated')
    expect(parsed.profile.skillScope).toBe('inherit')
  })

  it('writes and reads effort level', () => {
    const text = serializeAgentDocument(agent({}, 'high'))

    expect(text).toContain('effort: "high"')
    expect(parseAgentDocument(text, 'a.md').agent.effort).toBe('high')
    expect(parseAgentDocument('---\nid: a\nname: A\n---\n', 'a.md').agent.effort).toBeNull()
    expect(parseAgentInput({ effort: 'low' }, 'a.md').effort).toBe('low')
    expect(parseAgentInput({ effort: 'bogus' }, 'a.md').effort).toBeNull()
  })
})
