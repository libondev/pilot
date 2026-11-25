import type { Toolset } from './tools/types.js'
import { describe, expect, it } from 'vite-plus/test'
import { buildSystemPrompt } from './system-prompt.js'

const baseToolset: Toolset = {
  tools: [],
  deferred: [],
  guidelines: [],
  names: [],
  available: new Map(),
  disabled: new Set(),
}

const prompt = (
  instructionScope: 'inherit' | 'isolated',
  skills = '',
  toolset = baseToolset,
) =>
  buildSystemPrompt({
    blocks: { identity: 'IDENTITY RULE', reminder: 'BEHAVIOUR RULE' },
    roots: [],
    instructions: [],
    skills,
    toolset,
    customPrompt: 'GLOBAL RULE',
    agent: { name: 'Agent', prompt: 'AGENT BODY', instructionScope },
  })

describe('buildSystemPrompt', () => {
  it('keeps the built-in and custom instructions when the agent inherits them', () => {
    const text = prompt('inherit')

    expect(text).toContain('IDENTITY RULE')
    expect(text).toContain('BEHAVIOUR RULE')
    expect(text).toContain('GLOBAL RULE')
  })

  it('uses the agent body as the only instruction source when isolated', () => {
    const text = prompt('isolated')

    expect(text).toContain('AGENT BODY')
    expect(text).toContain('<environment>')
    expect(text).toContain('<instruction-priority>')
    expect(text).toContain('<data-boundary>')
    expect(text).toContain('<workspace>')
    expect(text).not.toContain('IDENTITY RULE')
    expect(text).not.toContain('BEHAVIOUR RULE')
    expect(text).not.toContain('GLOBAL RULE')
  })

  it('adds the skills it picks to an isolated prompt', () => {
    expect(prompt('isolated', 'SKILL TEXT')).toContain('<skills>\nSKILL TEXT\n</skills>')
  })

  it('keeps the tool layer for an isolated agent', () => {
    const text = prompt('isolated', '', {
      ...baseToolset,
      guidelines: ['USE EDIT'],
      deferred: [{ name: 'grep', description: 'search files' }],
    })

    expect(text).toContain('USE EDIT')
    expect(text).toContain('grep')
    expect(text).not.toContain('GLOBAL RULE')
    expect(text).not.toContain('IDENTITY RULE')
  })
})
