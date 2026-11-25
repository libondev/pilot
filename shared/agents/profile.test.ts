import { describe, expect, it } from 'vite-plus/test'
import { narrowToolMode, parseAgentTools } from './profile.js'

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
