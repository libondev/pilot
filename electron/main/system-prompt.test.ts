import type { NamedRoot } from '../../shared/chat/workspace-labels.js'
import type { Toolset } from './tools/types.js'
import { describe, expect, it } from 'vite-plus/test'
import { buildSystemPrompt, promptSkills, shellPathHint } from './system-prompt.js'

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
  roots: NamedRoot[] = [],
) =>
  buildSystemPrompt({
    blocks: { identity: 'IDENTITY RULE', reminder: 'BEHAVIOUR RULE' },
    roots,
    instructions: [],
    skills,
    toolset,
    model: { name: 'Test Model', id: 'test-model', provider: 'Test' },
    customPrompt: 'GLOBAL RULE',
    agent: { name: 'Agent', prompt: 'AGENT BODY', instructionScope },
  })

describe('buildSystemPrompt', () => {
  it('keeps the built-in and custom instructions when the agent inherits them', () => {
    const text = prompt('inherit')

    expect(text).toContain('IDENTITY RULE')
    expect(text).toContain('BEHAVIOUR RULE')
    expect(text).toContain('GLOBAL RULE')
    expect(text).toContain(
      "product rules (<identity>, <data-boundary>, <tool-guidelines>) win; then the user's message, workspace files, global preferences and <behaviour>, in that order.",
    )
  })

  it('keeps the model and date in a context block', () => {
    const text = prompt('inherit')

    expect(text).toContain('<context>')
    expect(text).toContain('Test Model')
    expect(text).toContain('never bring them up unprompted')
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

  it('asks for explicit Markdown file links in both prompt kinds', () => {
    expect(prompt('inherit')).toContain('<file-links>')
    expect(prompt('inherit')).toContain(
      '[use-mention.ts](src/composables/_internal/use-mention.ts:436)',
    )
    expect(prompt('isolated')).toContain('<file-links>')
  })

  it('describes shell paths only for Git Bash', () => {
    expect(shellPathHint(true)).toContain('E:/dir/file')
    expect(shellPathHint(false)).toBe('')
  })

  it('tells a multi-folder workspace where bash starts', () => {
    const text = prompt('inherit', '', baseToolset, [
      { label: 'frontend', path: '/work/frontend', connectionId: 'local' },
      { label: 'backend', path: '/work/backend', connectionId: 'local' },
    ])

    expect(text).toContain('bash starts in the primary folder')
  })

  it('reads back the skills a stored prompt advertises', () => {
    const text = [
      '<available_skills>',
      '<skill>',
      '<name>one</name>',
      '<description>a &amp; b</description>',
      '</skill>',
      '<skill>',
      '<name>two</name>',
      '</skill>',
      '</available_skills>',
    ].join('\n')

    expect(promptSkills(text)).toEqual([
      { name: 'one', description: 'a & b' },
      { name: 'two', description: '' },
    ])
    expect(promptSkills('no skills here')).toEqual([])
    expect(promptSkills(null)).toEqual([])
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
