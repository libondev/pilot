import { describe, expect, it } from 'vite-plus/test'
import { sourceChain, workspaceSources } from './source-chain.js'

const workspaces = [
  { id: 'w1', name: 'one', roots: ['/one', '/one-extra'] },
  { id: 'w2', name: 'two', roots: ['/two'] },
]

describe('sourceChain', () => {
  it('lists the nearest folder first when the first entry wins', () => {
    const sources = sourceChain({
      winner: 'first',
      local: workspaceSources(workspaces, (root) => `${root.path}/.agents/agents`),
      globalDir: '/home/user/.agents/agents',
      builtinDir: '/app/resources/agents',
    })

    expect(sources).toEqual([
      { path: '/one/.agents/agents', layer: 'workspace', workspace: { id: 'w1', name: 'one' } },
      {
        path: '/one-extra/.agents/agents',
        layer: 'workspace',
        workspace: { id: 'w1', name: 'one' },
      },
      { path: '/two/.agents/agents', layer: 'workspace', workspace: { id: 'w2', name: 'two' } },
      { path: '/home/user/.agents/agents', layer: 'global' },
      { path: '/app/resources/agents', layer: 'builtin' },
    ])
  })

  it("places imported folders below the user's own and above the build", () => {
    const sources = sourceChain({
      winner: 'first',
      local: [{ path: '/one/.agents/skills' }],
      globalDir: '/home/user/.agents/skills',
      imported: ['/imports/a'],
      builtinDir: '/app/resources/skills',
    })

    expect(sources.map((source) => [source.layer, source.path])).toEqual([
      ['workspace', '/one/.agents/skills'],
      ['global', '/home/user/.agents/skills'],
      ['imported', '/imports/a'],
      ['builtin', '/app/resources/skills'],
    ])
  })

  it('lists the weakest first when the last entry wins', () => {
    const sources = sourceChain({
      winner: 'last',
      local: ['/one', '/two'].map((path) => ({ path: `${path}/.agents/commands` })),
      globalDir: '/home/user/.agents/commands',
      builtinDir: '/app/resources/commands',
      imported: ['/imports/a', '/imports/b'],
    })

    expect(sources.map((source) => [source.layer, source.path])).toEqual([
      ['builtin', '/app/resources/commands'],
      ['imported', '/imports/a'],
      ['imported', '/imports/b'],
      ['global', '/home/user/.agents/commands'],
      ['workspace', '/two/.agents/commands'],
      ['workspace', '/one/.agents/commands'],
    ])
  })
})
