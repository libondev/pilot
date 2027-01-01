import type { NamedRoot } from '../../shared/chat/workspace-labels.js'
import type { PromptSections } from './system-prompt.js'
import type { Toolset } from './tools/types.js'
import { describe, expect, it } from 'vite-plus/test'
import {
  buildPromptUpdate,
  buildSystemPrompt,
  promptInputDigests,
  promptSkills,
  shellPathHint,
} from './system-prompt.js'

const baseToolset: Toolset = {
  tools: [],
  additions: [],
  deferred: [],
  unavailable: [],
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
      "product rules (<identity>, <data-boundary>, <tool-guidelines>, <subagent-context>) win; then the user's message, workspace instruction files (<instructions-block>), <agent-instructions>, <squad-instructions>, user instructions (<user-instructions> and user-scope files in <instructions-block>) and <behaviour>, in that order.",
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
    expect(prompt('inherit')).toContain('[app.ts](src/app.ts:42)')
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

  it('lists declared tools that are no longer available', () => {
    const text = prompt('inherit', '', { ...baseToolset, unavailable: ['edit'] })

    expect(text).toContain('<unavailable-tools>')
    expect(text).toContain('edit')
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

describe('prompt updates', () => {
  const sections = (over: Partial<PromptSections> = {}): PromptSections => ({
    customPrompt: 'GLOBAL RULE',
    agent: { name: 'Agent', prompt: 'AGENT BODY' },
    instructions: [],
    instructionsVersion: 'empty',
    skills: '',
    skillsVersion: 'no-skills',
    toolGuidelines: [],
    deferredTools: [],
    unavailableTools: [],
    ...over,
  })
  const file = { path: 'E:/repo/AGENTS.md', content: 'RULE A', scope: 'workspace' as const }

  it('changes the digest of a section only when its input or version changes', () => {
    const base = promptInputDigests(sections())

    expect(promptInputDigests(sections())).toEqual(base)
    expect(promptInputDigests(sections({ instructionsVersion: 'v2' })).instructions).not.toBe(
      base.instructions,
    )
    expect(promptInputDigests(sections({ skillsVersion: 'v2' })).skills).not.toBe(base.skills)
    expect(promptInputDigests(sections({ customPrompt: 'OTHER' })).custom).not.toBe(base.custom)
    expect(
      promptInputDigests(sections({ agent: { name: 'Agent', prompt: 'ELSE' } })).agent,
    ).not.toBe(base.agent)
  })

  it('carries only the changed sections and nothing when they all match', () => {
    const same = sections({ instructions: [file] })

    expect(
      buildPromptUpdate({
        baseline: promptInputDigests(same),
        current: promptInputDigests(same),
        sections: same,
      }),
    ).toBeNull()

    const changed = sections({
      instructions: [file],
      instructionsVersion: 'rule-a',
      skills: 'SKILL TEXT',
      skillsVersion: 'skill-text',
    })
    const update = buildPromptUpdate({
      baseline: promptInputDigests(sections()),
      current: promptInputDigests(changed),
      sections: changed,
    })

    expect(update).toContain('<context-update>')
    expect(update).toContain('RULE A')
    expect(update).toContain('<skills>\nSKILL TEXT\n</skills>')
    expect(update).not.toContain('GLOBAL RULE')
    expect(update).not.toContain('AGENT BODY')
  })

  it('replaces the tool sections when the available tools change', () => {
    const deferred = [{ name: 'grep', description: 'search files' }]
    const current = sections({ toolGuidelines: ['USE EDIT'], deferredTools: deferred })
    const update = buildPromptUpdate({
      baseline: promptInputDigests(sections()),
      current: promptInputDigests(current),
      sections: current,
    })

    expect(update).toContain('<tool-guidelines>')
    expect(update).toContain('USE EDIT')
    expect(update).toContain('<deferred-tools>')
    expect(update).toContain('grep')

    const cleared = sections()
    const removed = buildPromptUpdate({
      baseline: promptInputDigests(current),
      current: promptInputDigests(cleared),
      sections: cleared,
    })

    expect(removed).toContain('<tool-guidelines>')
    expect(removed).toContain('<deferred-tools>')
    expect(removed).toContain('no longer in effect')
  })

  it('tells the model which declared tools became unavailable', () => {
    const current = sections({ unavailableTools: ['edit'] })
    const update = buildPromptUpdate({
      baseline: promptInputDigests(sections()),
      current: promptInputDigests(current),
      sections: current,
    })

    expect(update).toContain('<unavailable-tools>')
    expect(update).toContain('edit')

    const cleared = sections()
    const removed = buildPromptUpdate({
      baseline: promptInputDigests(current),
      current: promptInputDigests(cleared),
      sections: cleared,
    })

    expect(removed).toContain('<unavailable-tools>')
    expect(removed).toContain('no longer in effect')
  })

  it('tells the model when a changed section no longer exists', () => {
    const current = sections({ customPrompt: '', instructions: [] })
    const update = buildPromptUpdate({
      baseline: promptInputDigests(sections()),
      current: promptInputDigests(current),
      sections: current,
    })

    expect(update).toContain('<user-instructions>')
    expect(update).toContain('no longer in effect')
  })

  it('guides squad leaders to avoid duplicate @mentions after delegate and keep file boundaries disjoint', () => {
    const text = buildSystemPrompt({
      blocks: { identity: 'IDENTITY', reminder: 'REMINDER' },
      roots: [],
      instructions: [],
      skills: '',
      toolset: baseToolset,
      model: { name: 'Test Model', id: 'test-model', provider: 'Test' },
      customPrompt: '',
      delegation: {
        shared: true,
        squadName: 'Dev Team',
        peerCommunication: true,
        roster: [
          { id: 'explore', name: 'Explore', role: 'Search' },
          { id: 'worker', name: 'Worker', role: 'Edit' },
        ],
      },
    })

    expect(text).toContain('<delegation>')
    expect(text).toContain('Act as the squad coordinator:')
    expect(text).toContain('`@<agent-id>#<n>`')
    expect(text).toContain(
      'do not also `@mention` the same agent on `shared_board` immediately after `delegate`',
    )
    expect(text).toContain(
      'continue the existing idle child session with `delegate` (`subagent_id`)',
    )
    expect(text).toContain('disjoint file boundaries')
  })

  it('tells squad members their final reply auto-posts and lists @leader even without other teammates', () => {
    const text = buildSystemPrompt({
      blocks: { identity: 'IDENTITY', reminder: 'REMINDER' },
      roots: [],
      instructions: [],
      skills: '',
      toolset: baseToolset,
      model: { name: 'Test Model', id: 'test-model', provider: 'Test' },
      customPrompt: '',
      subagentContext: {
        agentName: 'Solo',
        role: 'Implement',
        shared: true,
        squadName: 'Solo Squad',
        peerCommunication: true,
        teammates: [],
      },
    })

    expect(text).toContain('<subagent-context>')
    expect(text).toContain('automatically summarized onto `shared_board`')
    expect(text).toContain('do not duplicate your final conclusion')
    expect(text).toContain('`@<agent-id>#<n>`')
    expect(text).toContain('`@leader`')
  })

  it('emits context updates when delegation or subagent-context changes', () => {
    const base = sections({
      delegation: {
        shared: true,
        squadName: 'Dev Team',
        peerCommunication: true,
        roster: [{ id: 'explore', name: 'Explore', role: 'Search' }],
      },
      subagentContext: {
        agentName: 'Explore',
        shared: true,
        peerCommunication: true,
        teammates: [],
      },
    })
    const updated = sections({
      delegation: {
        shared: true,
        squadName: 'Dev Team',
        peerCommunication: false,
        roster: [
          { id: 'explore', name: 'Explore', role: 'Search' },
          { id: 'worker', name: 'Worker', role: 'Edit' },
        ],
      },
      subagentContext: {
        agentName: 'Explore',
        shared: true,
        peerCommunication: false,
        teammates: [{ id: 'worker', name: 'Worker', role: 'Edit' }],
      },
    })
    const update = buildPromptUpdate({
      baseline: promptInputDigests(base),
      current: promptInputDigests(updated),
      sections: updated,
    })

    expect(update).toContain('<delegation>')
    expect(update).toContain('worker')
    expect(update).toContain('<subagent-context>')
    expect(update).toContain('Member-to-member `@mention` wakeups are disabled')
  })
})
