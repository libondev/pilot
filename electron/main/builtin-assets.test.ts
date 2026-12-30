import type { Agent } from '../../shared/agents/profile.js'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vite-plus/test'
import { parseAgentDocument } from './agents-file.js'
import { parseSquadDocument } from './squads-file.js'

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
  it('ships coordinator as read-only planner/delegator, explore as read-only with low effort, bash, and lazy web tools, worker with bash edits, and reviewer read-only with bash', () => {
    const coordinator = agentOf('coordinator')
    const explore = agentOf('explore')
    const worker = agentOf('worker')
    const reviewer = agentOf('reviewer')

    expect(coordinator.profile.tools).toEqual({
      read: 'always',
      grep: 'always',
      find: 'always',
      ls: 'always',
      ask_user: 'always',
      web_browser: 'lazy',
      read_session: 'lazy',
      advisor: 'inherit',
      delegate: 'always',
      subagent: 'always',
    })
    expect(coordinator.profile.skillScope).toBe('inherit')
    expect(coordinator.profile.instructionScope).toBe('inherit')

    expect(explore.effort).toBe('low')
    expect(explore.profile.tools).toEqual({
      read: 'always',
      grep: 'always',
      find: 'always',
      ls: 'always',
      bash: 'always',
      web_search: 'lazy',
      web_fetch: 'lazy',
      read_session: 'lazy',
    })
    expect(explore.profile.skillScope).toBe('isolated')
    expect(worker.profile.tools).toEqual({
      read: 'always',
      grep: 'always',
      find: 'always',
      ls: 'always',
      edit: 'always',
      write: 'always',
      bash: 'always',
      background: 'always',
      web_fetch: 'lazy',
      web_search: 'lazy',
      web_browser: 'lazy',
      generate_image: 'inherit',
      'mcp__*': 'inherit',
    })
    expect(reviewer.profile.tools).toEqual({
      read: 'always',
      grep: 'always',
      find: 'always',
      ls: 'always',
      bash: 'always',
      read_session: 'lazy',
      advisor: 'inherit',
    })
    expect(reviewer.profile.skillScope).toBe('inherit')
  })

  it('ships dev-team with members that resolve to builtin agents', () => {
    const squadPath = join(process.cwd(), 'resources', 'builtin', 'squads', 'dev-team.md')
    const { squad } = parseSquadDocument(readFileSync(squadPath, 'utf8'), 'dev-team.md')
    const ids = new Set(agents.map((entry) => entry.id))

    expect(squad.id).toBe('dev-team')
    expect(squad.leaderId).toBe('coordinator')
    expect(ids.has(squad.leaderId!)).toBe(true)
    expect(squad.members.map((member) => member.agentId)).toEqual(['explore', 'worker'])

    for (const member of squad.members) {
      expect(ids.has(member.agentId)).toBe(true)
    }
  })
})
