import { describe, expect, it } from 'vite-plus/test'
import { subagentProfiles } from './subagent-profiles.js'

const writeTools = new Set(['edit', 'write'])
const forbidden = ['bash', 'explore', 'worker', 'advisor', 'codemode', 'pilot_config', 'ask_user']

describe('subagent profiles', () => {
  it('keeps explore read-only and on by default', () => {
    const explore = subagentProfiles.explore

    expect(explore.toolNames.some((name) => writeTools.has(name))).toBe(false)
    expect(explore.toolNames).not.toContain('bash')
    expect(explore.execute).toBe('direct')
    expect(explore.defaultMode).toBe('always')
  })

  it('gives the worker writes but no shell and no nesting', () => {
    const worker = subagentProfiles.worker

    expect(worker.toolNames).toEqual(expect.arrayContaining(['read', 'edit', 'write']))

    for (const name of forbidden) {
      expect(worker.toolNames).not.toContain(name)
    }

    expect(worker.execute).toBe('gate')
    expect(worker.defaultMode).toBe('lazy')
  })

  it('keeps the two profiles distinct', () => {
    expect(subagentProfiles.explore.toolNames).not.toEqual(subagentProfiles.worker.toolNames)
  })
})
