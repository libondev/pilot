import { describe, expect, it } from 'vite-plus/test'
import {
  decodeAgentOverride,
  narrowToolMode,
  parseAgentTools,
  parseStoredAgentOverrides,
  storedAgentOverride,
} from './profile.js'

describe('parseAgentTools', () => {
  it('reads a list as the agent whole set', () => {
    expect(parseAgentTools(['bash', 'read'])).toEqual({ bash: 'inherit', read: 'inherit' })
  })

  it('reads a map as the set plus how each tool reaches the model', () => {
    expect(parseAgentTools({ bash: 'always', read: 'lazy' })).toEqual({
      bash: 'always',
      read: 'lazy',
    })
  })

  it('keeps an explicit off and treats false as the same exclusion', () => {
    expect(parseAgentTools({ bash: 'off', edit: false, read: 'inherit' })).toEqual({
      bash: 'off',
      edit: 'off',
      read: 'inherit',
    })
  })

  it('leaves anything it cannot read empty', () => {
    expect(parseAgentTools('bash')).toEqual({})
    expect(parseAgentTools(null)).toEqual({})
  })
})

describe('narrowToolMode', () => {
  it('lets an explicit mode override a global off', () => {
    expect(narrowToolMode('off', 'always')).toBe('always')
    expect(narrowToolMode('off', 'lazy')).toBe('lazy')
  })

  it('keeps an explicit exclusion off', () => {
    expect(narrowToolMode('lazy', 'off')).toBe('off')
    expect(narrowToolMode('always', 'off')).toBe('off')
  })

  it('follows the global mode when the agent says nothing', () => {
    expect(narrowToolMode('lazy', undefined)).toBe('lazy')
    expect(narrowToolMode('lazy', 'inherit')).toBe('lazy')
    expect(narrowToolMode('off', 'inherit')).toBe('off')
  })

  it('lets the agent pick how an enabled tool reaches the model', () => {
    expect(narrowToolMode('lazy', 'always')).toBe('always')
  })
})

describe('agent overrides', () => {
  it('round-trips every overridable field through its stored form', () => {
    const override = {
      description: 'Edited',
      model: { providerId: 'provider-a', modelId: 'model/x' },
      effort: 'high' as const,
      prompt: 'Do it.',
      profile: {
        tools: { read: 'lazy' as const },
        skillScope: 'isolated' as const,
        skillNames: ['git'],
        instructionScope: 'isolated' as const,
      },
    }
    const stored = storedAgentOverride(override)

    expect(stored).toEqual({
      description: 'Edited',
      model: 'provider-a/model/x',
      effort: 'high',
      prompt: 'Do it.',
      profile: {
        tools: { read: 'lazy' },
        skillScope: 'isolated',
        skillNames: ['git'],
        instructionScope: 'isolated',
      },
    })
    expect(decodeAgentOverride(stored)).toEqual(override)
  })

  it('keeps empty values as explicitly unset', () => {
    expect(storedAgentOverride({ model: null, effort: null })).toEqual({ model: '', effort: '' })
    expect(decodeAgentOverride({ model: '', effort: '' })).toEqual({ model: null, effort: null })
  })

  it('drops unreadable fields and entries, keeping the readable ones', () => {
    expect(
      parseStoredAgentOverrides({
        good: {
          model: 'provider-a/model-x',
          effort: '',
          description: 'Edited',
          profile: {
            tools: ['read', 'bash'],
            skillNames: ['a', 'b'],
            skillScope: 'isolated',
            instructionScope: 'nope',
          },
        },
        partial: {
          description: 'Kept',
          model: 'no-slash',
          effort: 'enormous',
          prompt: 42,
          profile: { instructionScope: 'nope' },
        },
        empty: { model: 'no-slash' },
        'bad id': { description: 'x' },
        notRecord: 'x',
      }),
    ).toEqual({
      good: {
        model: 'provider-a/model-x',
        effort: '',
        description: 'Edited',
        profile: {
          tools: { read: 'inherit', bash: 'inherit' },
          skillNames: ['a', 'b'],
          skillScope: 'isolated',
        },
      },
      partial: { description: 'Kept' },
    })
    expect(parseStoredAgentOverrides(null)).toEqual({})
  })
})
