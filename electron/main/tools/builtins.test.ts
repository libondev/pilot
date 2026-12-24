import type { ToolHost, ToolModule } from './types.js'
import type { AgentTool } from '@earendil-works/pi-agent-core'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vite-plus/test'
import { builtinModules, withResolvedPath } from './builtins.js'
import { findModule } from './find.js'
import { isConcurrencySafe } from './types.js'

const modules: ToolModule[] = [...builtinModules, findModule]
const moduleOf = (name: string) => modules.find((module) => module.name === name)

describe('concurrency safety', () => {
  it('marks only the read-only builtins as safe to run together', () => {
    const safe = modules
      .filter((module) => module.concurrencySafe === true)
      .map((module) => module.name)

    expect(safe).toEqual(['read', 'grep', 'ls', 'find'])

    for (const name of ['bash', 'edit', 'write']) {
      expect(moduleOf(name)?.concurrencySafe, name).toBeUndefined()
    }
  })

  it('carries the marker onto the built tool through the builtin wrapper', () => {
    const host = { cwd: '.', roots: [], env: () => ({}) } as unknown as ToolHost

    expect(isConcurrencySafe(moduleOf('read')?.create(host))).toBe(true)
    expect(isConcurrencySafe(moduleOf('edit')?.create(host))).toBe(false)
  })
})

describe('workspace tool guidance', () => {
  it('steers bash only to tools that are declared up front', () => {
    const guideline = moduleOf('bash')?.guideline ?? ''
    const steered = modules.filter(
      (module) => module.name !== 'bash' && guideline.includes(`\`${module.name}\``),
    )

    expect(steered.map((module) => module.name)).toEqual(
      expect.arrayContaining(['grep', 'find', 'ls', 'read']),
    )

    for (const module of steered) {
      expect(module.locked === true || module.defaultMode === 'always', module.name).toBe(true)
    }
  })
})

const remoteStub = (): AgentTool<any> =>
  ({
    name: 'read',
    description: 'read',
    parameters: { type: 'object', properties: { path: { type: 'string' } } },
    execute: async () => {
      throw new Error('the remote backend must not run for a host skill path')
    },
  }) as unknown as AgentTool<any>

const hostResolving = (path: string, connectionId: string): ToolHost =>
  ({
    resolvePath: () => ({
      path,
      location: { connectionId, path },
      note: null,
    }),
  }) as unknown as ToolHost

describe('host skill paths from a remote workspace', () => {
  it('runs a read against the host tool instead of the remote backend', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pilot-host-skill-'))
    const file = join(dir, 'SKILL.md')
    writeFileSync(file, '---\nname: host-skill\ndescription: Host skill\n---\n\nHost body\n')

    try {
      const read = withResolvedPath(remoteStub(), 'read', hostResolving(file, 'local'), 'ssh:test')
      const result = await read.execute('call-1', { path: file })
      const text = result.content
        .filter((block): block is { type: 'text'; text: string } => block.type === 'text')
        .map((block) => block.text)
        .join('\n')

      expect(text).toContain('Host body')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('keeps host skill files read-only for write tools', async () => {
    const edit = withResolvedPath(
      remoteStub(),
      'edit',
      hostResolving('/host/SKILL.md', 'local'),
      'ssh:test',
    )

    await expect(edit.execute('call-1', { path: '/host/SKILL.md' })).rejects.toThrow(/read-only/)
  })

  it('refuses a path belonging to a connection other than the workspace', async () => {
    const read = withResolvedPath(
      remoteStub(),
      'read',
      hostResolving('/tmp/a.md', 'ssh:other'),
      'ssh:test',
    )

    await expect(read.execute('call-1', { path: '/tmp/a.md' })).rejects.toThrow(
      /another connection/,
    )
  })
})
