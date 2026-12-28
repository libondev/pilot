import type { Agent } from '../../shared/agents/profile.js'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vite-plus/test'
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
