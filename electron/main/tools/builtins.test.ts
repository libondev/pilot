import type { ToolHost, ToolModule } from './types.js'
import type { AgentTool } from '@earendil-works/pi-agent-core'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vite-plus/test'
import { backgroundModule } from './background.js'
import { builtinModules, withResolvedPath } from './builtins.js'
import { createPilotEditTool, createPilotReadTool, createPilotWriteTool } from './file-tools.js'
import { findModule } from './find.js'
import { isConcurrencySafe, subjectOfTool } from './types.js'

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
    expect(subjectOfTool(moduleOf('write')?.create(host))?.({ path: 'src/a.ts' })).toEqual({
      path: 'src/a.ts',
    })
    expect(subjectOfTool(moduleOf('bash')?.create(host))?.({ command: 'pnpm test' })).toEqual({
      command: 'pnpm test',
    })
  })
})

describe('workspace tool guidance', () => {
  it('steers bash only to tools that are declared up front', () => {
    const allNames = new Set([...modules.map((module) => module.name), 'background'])
    const rawGuideline = moduleOf('bash')?.guideline
    const guideline =
      typeof rawGuideline === 'function' ? rawGuideline(allNames) : (rawGuideline ?? '')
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

  it('omits edit, write, and background from bash guidance when those tools are unreachable', () => {
    const rawGuideline = moduleOf('bash')?.guideline
    const readOnly =
      typeof rawGuideline === 'function'
        ? rawGuideline(new Set(['bash', 'read', 'grep', 'find', 'ls']))
        : ''

    expect(readOnly).toContain('`grep`')
    expect(readOnly).toContain('`read`')
    expect(readOnly).not.toContain('`edit`')
    expect(readOnly).not.toContain('`write`')
    expect(readOnly).not.toContain('`background`')
    expect(readOnly).not.toContain('roll-backable')
  })

  it('keeps background unlocked, defaults it on, and loads it with bash', () => {
    expect(backgroundModule.locked).toBeFalsy()
    expect(backgroundModule.defaultMode).toBe('always')
    expect(backgroundModule.guideline).toBeUndefined()
    expect(moduleOf('bash')?.loadsWith).toEqual(['background'])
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

  it('allows reading a host skill file by alternate spelling while keeping edit read-only', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pilot-host-skill-spelling-'))
    const actualName = 'Screenshot 10.00.00\u202FAM.txt'
    const actualPath = join(dir, actualName)
    writeFileSync(actualPath, 'host spelling content\n')

    const host = {
      resolvePath: (raw: string) => {
        const full = join(dir, raw)

        return { path: full, location: { connectionId: 'local', path: full }, note: null }
      },
    } as unknown as ToolHost

    try {
      const read = withResolvedPath(remoteStub(), 'read', host, 'ssh:test')
      const result = await read.execute('call-1', { path: 'Screenshot 10.00.00 AM.txt' })
      const text = result.content
        .filter((block): block is { type: 'text'; text: string } => block.type === 'text')
        .map((block) => block.text)
        .join('\n')

      expect(text).toContain('host spelling content')
      expect(text).toContain(`[Resolved path: ${actualName}]`)

      const edit = withResolvedPath(remoteStub(), 'edit', host, 'ssh:test')
      await expect(edit.execute('call-2', { path: 'Screenshot 10.00.00 AM.txt' })).rejects.toThrow(
        /read-only/,
      )
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('Unicode path spelling fallback', () => {
  it('resolves alternate spellings for read and edit, but keeps write literal', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pilot-builtins-spelling-'))
    const actualName = 'Screenshot 10.00.00\u202FAM.txt'
    const requestedName = 'Screenshot 10.00.00 AM.txt'
    const actualPath = join(dir, actualName)
    const requestedPath = join(dir, requestedName)
    writeFileSync(actualPath, 'hello world\n')

    const host = {
      resolvePath: (raw: string) => {
        const full = join(dir, raw)

        return { path: full, location: { connectionId: 'local', path: full }, note: null }
      },
    } as unknown as ToolHost

    try {
      const read = withResolvedPath(createPilotReadTool(dir), 'read', host, 'local')
      const readResult = await read.execute('call-1', { path: requestedName })
      const readText = readResult.content
        .filter((block): block is { type: 'text'; text: string } => block.type === 'text')
        .map((block) => block.text)
        .join('\n')

      expect(readText).toContain('hello world')
      expect(readText).toContain(`[Resolved path: ${actualName}]`)

      const edit = withResolvedPath(createPilotEditTool(dir), 'edit', host, 'local')
      const editResult = await edit.execute('call-2', {
        path: requestedName,
        edits: [{ oldText: 'world', newText: 'pilot' }],
      })
      const editText = editResult.content
        .filter((block): block is { type: 'text'; text: string } => block.type === 'text')
        .map((block) => block.text)
        .join('\n')

      expect(readFileSync(actualPath, 'utf-8')).toBe('hello pilot\n')
      expect(editText).toContain(`[Resolved path: ${actualName}]`)

      const write = withResolvedPath(createPilotWriteTool(dir), 'write', host, 'local')
      await write.execute('call-3', { path: requestedName, content: 'literal write\n' })

      expect(existsSync(requestedPath)).toBe(true)
      expect(readFileSync(requestedPath, 'utf-8')).toBe('literal write\n')
      expect(readFileSync(actualPath, 'utf-8')).toBe('hello pilot\n')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
