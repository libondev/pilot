import type { Agent } from '../../shared/agents/profile.js'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vite-plus/test'
import { isAgentId } from '../../shared/agents/profile.js'
import { parseAgentDocument } from './agents-file.js'

const dir = join(process.cwd(), 'resources', 'builtin', 'agents')
const agents: Agent[] = readdirSync(dir)
  .filter((name) => name.endsWith('.md'))
  .map((name) => parseAgentDocument(readFileSync(join(dir, name), 'utf8'), name).agent)

const agentOf = (id: string): Agent => {
  const found = agents.find((entry) => entry.id === id)

  if (!found) {
    throw new Error(`no builtin agent with id ${id}`)
  }

  return found
}

describe('builtin agents', () => {
  it('ships builtin agents under valid ids', () => {
    expect(agents.map((entry) => entry.id).sort()).toEqual([
      'explore',
      'minimal',
      'reviewer',
      'worker',
    ])

    for (const entry of agents) {
      expect(isAgentId(entry.id)).toBe(true)
      expect(entry.name.trim()).not.toBe('')
      expect(entry.description.trim()).not.toBe('')
    }
  })

  it('keeps minimal to a one-line system prompt and the shell and file tools', () => {
    const profile = agentOf('minimal').profile

    expect(profile.tools).toEqual({ bash: 'always', edit: 'always', write: 'always' })
    expect(profile.instructionScope).toBe('isolated')
    // `isolated` makes the agent self-contained: no skill catalog unless it names some
    expect(profile.skillScope).toBe('isolated')
    expect(profile.skillNames).toEqual([])
  })

  it('ships explore as read-only with low effort, worker with bash edits, and reviewer read-only with bash', () => {
    const explore = agentOf('explore')
    const worker = agentOf('worker')
    const reviewer = agentOf('reviewer')

    expect(explore.effort).toBe('low')
    expect(Object.keys(explore.profile.tools).sort()).toEqual(['find', 'grep', 'ls', 'read'])
    expect(explore.profile.skillScope).toBe('isolated')
    expect(Object.keys(worker.profile.tools).sort()).toEqual([
      'bash',
      'edit',
      'find',
      'grep',
      'ls',
      'read',
      'write',
    ])
    expect(Object.keys(reviewer.profile.tools).sort()).toEqual([
      'bash',
      'find',
      'grep',
      'ls',
      'read',
    ])
    expect(reviewer.profile.skillScope).toBe('isolated')
  })
})
