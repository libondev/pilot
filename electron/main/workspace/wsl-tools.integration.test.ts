import type { NamedRoot } from '../../../shared/chat/workspace-labels.js'
import type { ToolHost } from '../tools/types.js'
import type { WorkspaceBackend } from './types.js'
import type { AgentTool, AgentToolResult } from '@earendil-works/pi-agent-core'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vite-plus/test'
import { setDataDirForTest } from '../../../shared/storage/json-file.js'
import { findModule } from '../tools/find.js'

const enabled = process.env.PILOT_TEST_WSL === '1'
const distro = process.env.PILOT_TEST_WSL_DISTRO?.trim() || 'Ubuntu'

const textOf = (result: AgentToolResult<unknown>): string =>
  result.content
    .filter((block) => block.type === 'text')
    .map((block) => (block.type === 'text' ? block.text : ''))
    .join('\n')

describe.skipIf(!enabled)('WSL workspace tools integration', () => {
  const sessionId = randomUUID()
  const connectionId = `wsl-m2-${randomUUID()}`
  const dataHome = mkdtempSync(join(tmpdir(), 'pilot-m2-'))
  let backend: WorkspaceBackend
  let root = ''
  let host: ToolHost
  let tools: Map<string, AgentTool<any>>
  let hasRg = false
  let removeWorkspaceConnection: (id: string) => void
  let stopAllBackground: () => Promise<void>
  let listBackground: (sessionId: string) => { id: string; status: string }[]
  let outputBackground: (id: string, options?: { sessionId?: string }) => { output: string }
  let stopBackground: (id: string, sessionId?: string) => Promise<{ status: string }>
  let closeChatDatabase: () => void

  const location = (path: string) => ({ connectionId, path })
  const pathOf = (relative: string) => (relative ? `${root}/${relative}` : root)

  beforeAll(async () => {
    setDataDirForTest(dataHome)
    const { saveStoredConnection } = await import('../../../shared/workspace/connection-store.js')
    const db = await import('../../../shared/chat/chat-db.js')
    const registry = await import('./registry.js')
    const { createPathResolver } = await import('../tools/paths.js')
    const { builtinModules } = await import('../tools/builtins.js')
    const background = await import('../background/registry.js')

    closeChatDatabase = db.closeChatDatabase
    removeWorkspaceConnection = registry.removeWorkspaceConnection
    stopAllBackground = background.stopAllBackground
    listBackground = background.listBackground
    outputBackground = background.outputBackground
    stopBackground = background.stopBackground

    saveStoredConnection({ id: connectionId, kind: 'wsl', name: 'WSL test', distro })
    backend = registry.workspaceBackend(connectionId)
    const state = await registry.ensureWorkspaceConnection(connectionId)
    expect(state.state).toBe('ready')
    const home = state.state === 'ready' ? state.home : ''

    root = `${home}/.cache/pilot-m2-${randomUUID()}`
    await backend.fs.mkdir(location(root), { recursive: true })

    const roots: NamedRoot[] = [{ label: 'repo', path: root, connectionId }]
    host = {
      sessionId,
      cwd: root,
      env: {},
      roots,
      resolvePath: createPathResolver(roots, registry.workspacePathOptions()),
      notify: () => undefined,
      ask: async () => ({}),
      setTodos: () => undefined,
    }
    tools = new Map([
      ...builtinModules.map((module) => [module.name, module.create(host)] as const),
      ['find', findModule.create(host)] as const,
    ])

    const probe = await backend.exec.capture(connectionId, {
      cwd: root,
      mode: 'bash-login',
      command: 'command -v rg',
    })
    hasRg = probe.exitCode === 0
  }, 120_000)

  afterAll(async () => {
    await stopAllBackground?.().catch(() => undefined)
    await backend?.fs.remove(location(root), { recursive: true }).catch(() => undefined)
    removeWorkspaceConnection?.(connectionId)
    closeChatDatabase?.()
    setDataDirForTest(undefined)
    rmSync(dataHome, { recursive: true, force: true })
  }, 60_000)

  const runTool = async (name: string, args: unknown, signal?: AbortSignal) => {
    const tool = tools.get(name)
    expect(tool, `missing tool ${name}`).toBeDefined()
    return tool!.execute('call-1', args, signal)
  }

  it('writes, reads, lists and edits files with remote POSIX paths and permissions', async () => {
    const writeResult = await runTool('write', { path: 'src/hello.txt', content: '你好\nline2\n' })

    expect(textOf(writeResult)).toBe(`Successfully wrote to ${pathOf('src/hello.txt')}`)

    const info = await backend.fs.stat(location(pathOf('src/hello.txt')))

    expect(info.type).toBe('file')
    expect(info.mode & 0o777).toBe(0o644)
    expect(await backend.fs.readFile(location(pathOf('src/hello.txt')))).toEqual(
      Buffer.from('你好\nline2\n', 'utf-8'),
    )
    expect(textOf(await runTool('read', { path: 'src/hello.txt' }))).toBe('你好\nline2\n')

    const script = await runTool('write', {
      path: 'scripts/run.sh',
      content: '#!/bin/sh\necho hi\n',
    })

    expect(textOf(script)).toContain('Successfully wrote to')
    expect((await backend.fs.stat(location(pathOf('scripts/run.sh')))).mode & 0o777).toBe(0o755)

    const source = 'const value = 1\r\nconst other = 2\r\n'
    const crlfPath = pathOf('src/formatted.ts')

    await backend.fs.writeFile(
      location(crlfPath),
      Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(source, 'latin1')]),
      { createMode: 0o644 },
    )
    await runTool('write', { path: 'src/formatted.ts', content: 'x\ny\n' })

    expect(await backend.fs.readFile(location(crlfPath))).toEqual(
      Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('x\r\ny\r\n', 'latin1')]),
    )

    const edited = await runTool('edit', {
      path: 'src/formatted.ts',
      edits: [{ oldText: 'x', newText: 'changed' }],
    })

    expect(textOf(edited)).toContain(`Successfully replaced 1 block(s) in ${crlfPath}.`)
    expect(await backend.fs.readFile(location(crlfPath))).toEqual(
      Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('changed\r\ny\r\n', 'latin1')]),
    )

    await backend.fs.writeFile(location(pathOf('src/binary.bin')), Buffer.from([0, 1, 2, 3]))
    expect(textOf(await runTool('read', { path: 'src/binary.bin' }))).toContain('Binary file:')

    await backend.fs.mkdir(location(pathOf('src/sub')), { recursive: true })
    const listed = textOf(await runTool('ls', { path: 'src' }))

    expect(listed.split('\n')).toContain('sub/')
    expect(listed.split('\n')).toContain('hello.txt')
  }, 60_000)

  it('runs bash commands in the distribution with the right cwd, timeout and cleanup', async () => {
    const result = await runTool('bash', {
      command: "pwd; printf 'ok\\n'; uname -s; go version",
    })

    expect(result.isError).toBeFalsy()
    expect(textOf(result)).toContain(root)
    expect(textOf(result)).toContain('ok')
    expect(textOf(result)).toContain('Linux')
    expect(textOf(result)).toContain('go version')

    await backend.fs.writeFile(
      location(pathOf('go.mod')),
      Buffer.from('module pilotm2\n\ngo 1.22\n'),
    )
    await backend.fs.writeFile(
      location(pathOf('main.go')),
      Buffer.from('package main\n\nfunc add(a, b int) int { return a + b }\n'),
    )
    await backend.fs.writeFile(
      location(pathOf('main_test.go')),
      Buffer.from(
        'package main\n\nimport "testing"\n\nfunc TestAdd(t *testing.T) {\n\tif add(1, 2) != 3 {\n\t\tt.Fatal("bad add")\n\t}\n}\n',
      ),
    )

    const tested = await runTool('bash', { command: 'go test ./...' })

    expect(tested.isError).toBeFalsy()
    expect(textOf(tested)).toContain('ok')

    const controller = new AbortController()
    const pending = runTool('bash', { command: 'sleep 43.321' }, controller.signal)

    setTimeout(() => controller.abort(), 150)
    const aborted = await pending.catch((error) => error)

    expect(String(aborted?.message ?? aborted)).toBeTruthy()

    const timedOut = await runTool('bash', { command: 'sleep 43.321', timeout: 0.3 }).catch(
      (error) => error,
    )

    expect(String(timedOut?.message ?? timedOut)).toContain('Command timed out after 0.3 seconds')

    await new Promise((resolve) => setTimeout(resolve, 200))
    const leftovers = await backend.exec.capture(connectionId, {
      cwd: root,
      mode: 'bash-login',
      command: "pgrep -f 'sleep 43[.]321' || true",
    })

    expect(leftovers.stdout.toString('utf8').trim()).toBe('')
  }, 90_000)

  it('greps inside the distribution through rg and reports a missing binary clearly', async () => {
    await backend.fs.writeFile(
      location(pathOf('src/greppable.ts')),
      Buffer.from('const alpha = 1\nconst needleHere = alpha\n'),
    )

    if (hasRg) {
      const matched = textOf(
        await runTool('grep', { pattern: 'needleHere', path: 'src', glob: '*.ts' }),
      )

      expect(matched).toContain('greppable.ts:2:')

      const none = textOf(
        await runTool('grep', { pattern: 'definitely-missing-token', path: 'src' }),
      )

      expect(none).toBe('No matches found')
    } else {
      const missing = await runTool('grep', { pattern: 'needleHere', path: 'src' }).catch(
        (error) => error,
      )

      expect(String(missing?.message ?? missing)).toMatch(/ripgrep \(rg\) is not available/)
    }
  }, 60_000)

  it('finds files through remote git and respects gitignore', async () => {
    await backend.exec.capture(connectionId, {
      cwd: root,
      mode: 'argv',
      program: 'git',
      args: ['init', '--quiet'],
    })
    await backend.fs.writeFile(location(pathOf('.gitignore')), Buffer.from('ignored.ts\n'))
    await backend.fs.writeFile(location(pathOf('ignored.ts')), Buffer.from('ignored'))
    await backend.fs.writeFile(location(pathOf('src/found.ts')), Buffer.from('found'))

    const found = textOf(await runTool('find', { pattern: '*.ts', path: '.' }))

    expect(found).toContain('src/found.ts')
    expect(found).not.toContain('ignored.ts')
  }, 60_000)

  it('honours .gitignore in a non-git remote folder for @ search and find fallback', async () => {
    const { searchWorkspaceFiles } = await import('../file-index.js')
    const folder = `${root}/no-git-${randomUUID()}`

    await backend.fs.mkdir(location(`${folder}/sub`), { recursive: true })
    await backend.fs.writeFile(
      location(`${folder}/.gitignore`),
      Buffer.from('ignored.txt\nsub/ignored-two.txt\n'),
    )
    await backend.fs.writeFile(location(`${folder}/kept.txt`), Buffer.from('kept'))
    await backend.fs.writeFile(location(`${folder}/ignored.txt`), Buffer.from('ignored'))
    await backend.fs.writeFile(location(`${folder}/sub/kept-two.txt`), Buffer.from('kept-two'))
    await backend.fs.writeFile(
      location(`${folder}/sub/ignored-two.txt`),
      Buffer.from('ignored-two'),
    )

    const namedRoot: NamedRoot = { label: 'nogit', path: folder, connectionId }
    const mentioned = await searchWorkspaceFiles([namedRoot], 'txt')
    const names = mentioned.map((entry) => entry.display)

    expect(names).toContain('kept.txt')
    expect(names).toContain('sub/kept-two.txt')
    expect(names).not.toContain('ignored.txt')
    expect(names).not.toContain('sub/ignored-two.txt')

    const found = textOf(await runTool('find', { pattern: '*.txt', path: folder }))

    expect(found).toContain('kept.txt')
    expect(found).toContain('sub/kept-two.txt')
    expect(found).not.toContain('ignored.txt')
    expect(found).not.toContain('ignored-two.txt')
  }, 60_000)

  it('indexes, discovers project configs and serves git over the remote connection', async () => {
    const rootNamed: NamedRoot = { label: 'repo', path: root, connectionId }
    const gitRun = async (args: string[]) => {
      const result = await backend.exec.capture(connectionId, {
        cwd: root,
        mode: 'argv',
        program: 'git',
        args,
      })

      expect(result.exitCode, result.stderr.toString('utf8')).toBe(0)
    }

    await backend.fs.mkdir(location(pathOf('.agents/skills/m4-demo')), { recursive: true })
    await backend.fs.mkdir(location(pathOf('.agents/commands')), { recursive: true })
    await backend.fs.mkdir(location(pathOf('.agents/agents')), { recursive: true })
    await backend.fs.writeFile(
      location(pathOf('src/index-target.ts')),
      Buffer.from('export const target = 1\n'),
    )
    await backend.fs.writeFile(
      location(pathOf('AGENTS.md')),
      Buffer.from('M4 remote instructions\n'),
    )
    await backend.fs.writeFile(
      location(pathOf('.agents/skills/m4-demo/SKILL.md')),
      Buffer.from('---\nname: m4-demo\ndescription: Remote skill\n---\n\nBody\n'),
    )
    await backend.fs.writeFile(
      location(pathOf('.agents/commands/m4-hello.md')),
      Buffer.from('---\ndescription: Remote command\n---\n\nSay hello\n'),
    )
    await backend.fs.writeFile(
      location(pathOf('.agents/agents/m4-agent.md')),
      Buffer.from(
        '---\nid: m4-agent\nname: M4 Agent\ndescription: Remote agent\n---\n\nDo things\n',
      ),
    )

    const { searchWorkspaceFiles } = await import('../file-index.js')
    const { instructionFiles } = await import('../instructions.js')
    const { skillsSnapshot } = await import('../skills.js')
    const { commandRows } = await import('../command-discovery.js')
    const { agentFor } = await import('../agents.js')

    const indexed = await searchWorkspaceFiles([rootNamed], 'index-target')

    expect(indexed[0]?.path).toBe(pathOf('src/index-target.ts'))
    expect(indexed[0]?.display).toBe('src/index-target.ts')

    const instructions = (await instructionFiles([rootNamed])).filter(
      (file) => file.scope === 'workspace',
    )

    expect(instructions.map((file) => [file.path, file.content.trim()])).toContainEqual([
      pathOf('AGENTS.md'),
      'M4 remote instructions',
    ])

    const skills = (await skillsSnapshot([rootNamed], null)).text

    expect(skills).toContain('<name>m4-demo</name>')
    expect(skills).toContain(`<location>${pathOf('.agents/skills/m4-demo/SKILL.md')}</location>`)

    const commands = await commandRows([rootNamed])

    expect(commands).toContainEqual(
      expect.objectContaining({
        name: 'm4-hello',
        path: pathOf('.agents/commands/m4-hello.md'),
        source: 'workspace',
      }),
    )

    const agent = await agentFor([rootNamed], 'm4-agent')

    expect(agent?.path).toBe(pathOf('.agents/agents/m4-agent.md'))
    expect(agent?.source).toBe('workspace')

    const { addChatContainer } = await import('../../../shared/chat/chat-store.js')
    const { changesOf, fileOf, unstagedOf, discardUnstagedOf } = await import('../git-diff.js')
    const container = addChatContainer({
      kind: 'folder',
      name: 'remote git',
      roots: [{ id: randomUUID(), connectionId, path: root, name: null }],
      file: null,
    })

    await gitRun(['-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'add', '-A'])
    await gitRun([
      '-c',
      'user.name=Test',
      '-c',
      'user.email=test@example.com',
      'commit',
      '-m',
      'init',
    ])

    await backend.fs.writeFile(location(pathOf('src/found.ts')), Buffer.from('changed\n'))

    const changes = await changesOf(container.id)

    expect(changes.projects[0]?.path).toBe(root)
    expect(changes.projects[0]?.state).toBe('ok')
    expect(changes.projects[0]?.files.map((file) => file.path)).toContain('src/found.ts')

    const diff = await fileOf(root, {
      path: 'src/found.ts',
      from: null,
      status: 'modified',
    })

    expect(diff).toEqual({ ok: true, original: 'found', current: 'changed\n', binary: false })

    const unstaged = await unstagedOf(container.id)

    expect(unstaged.projects[0]?.files.map((file) => file.path)).toContain('src/found.ts')

    const discarded = await discardUnstagedOf(container.id)

    expect(discarded.failures).toEqual([])
    expect((await backend.fs.readFile(location(pathOf('src/found.ts')))).toString('utf8')).toBe(
      'found',
    )
  }, 90_000)

  it('captures and restores remote files through checkpoints, preserving mode and conflicts', async () => {
    const { randomUUID: newId } = await import('node:crypto')
    const { defaultChatContainerId } = await import('../../../shared/chat/chat.js')
    const { chatDatabase } = await import('../../../shared/chat/chat-db.js')
    const { startSession } = await import('../../../shared/chat/chat-store.js')
    const { applyRollback, captureBefore, commitTurn, openTurn, planRollback } =
      await import('../checkpoints.js')
    const checkpointSessionId = newId()

    startSession({
      id: checkpointSessionId,
      containerId: defaultChatContainerId,
      model: { providerId: 'test', modelId: 'test' },
      effort: 'off',
      prompt: 'edit',
      runId: newId(),
      owner: 'm2-test',
      replyId: newId(),
    })

    const row = chatDatabase()
      .prepare("select id from messages where session_id = ? and role = 'user'")
      .get(checkpointSessionId) as { id: string }
    const turn = openTurn(checkpointSessionId)
    const checkpointPath = pathOf('src/checkpoint.sh')

    await backend.fs.writeFile(location(checkpointPath), Buffer.from('before\n'), {
      createMode: 0o755,
    })
    await captureBefore(turn, 'write', { path: checkpointPath }, host.resolvePath)
    await runTool('write', { path: checkpointPath, content: 'after\n' })

    const changes = await commitTurn(turn, 100)

    expect(changes.map((change) => change.path)).toContain(checkpointPath)

    let plan = await planRollback(checkpointSessionId, row.id)

    expect(plan?.files).toMatchObject([
      { path: checkpointPath, action: 'restore', conflict: false },
    ])

    await applyRollback(plan!)
    expect((await backend.fs.readFile(location(checkpointPath))).toString('utf8')).toBe('before\n')
    expect((await backend.fs.stat(location(checkpointPath))).mode & 0o777).toBe(0o755)

    await backend.fs.writeFile(location(checkpointPath), Buffer.from('manual\n'), {
      createMode: 0o755,
    })
    plan = await planRollback(checkpointSessionId, row.id)
    expect(plan?.files[0]?.conflict).toBe(true)
    await expect(applyRollback(plan!)).rejects.toThrow('chat.rollbackChanged')
    await applyRollback(plan!, plan!.confirmation)
    expect((await backend.fs.readFile(location(checkpointPath))).toString('utf8')).toBe('before\n')
  }, 60_000)

  it('reaches a host skill folder from the remote workspace through the host tools', async () => {
    const registry = await import('./registry.js')
    const { createPathResolver } = await import('../tools/paths.js')
    const { builtinModules } = await import('../tools/builtins.js')
    const skillDir = mkdtempSync(join(tmpdir(), 'pilot-host-skill-'))
    const skillFile = join(skillDir, 'SKILL.md')
    const reference = join(skillDir, 'review.md')

    writeFileSync(
      skillFile,
      '---\nname: host-skill\ndescription: Host skill\n---\n\nSee review.md\n',
    )
    writeFileSync(reference, 'Host reference body\n')

    try {
      const roots: NamedRoot[] = [{ label: 'repo', path: root, connectionId }]
      const hostWithSkills: ToolHost = {
        ...host,
        resolvePath: createPathResolver(roots, {
          ...registry.workspacePathOptions(),
          hostRoots: () => [skillDir],
        }),
      }
      const read = builtinModules.find((module) => module.name === 'read')!.create(hostWithSkills)
      const result = await read.execute('call-host-skill', { path: reference })

      expect(textOf(result)).toContain('Host reference body')

      const edit = builtinModules.find((module) => module.name === 'edit')!.create(hostWithSkills)

      await expect(
        edit.execute('call-host-edit', { path: reference, oldText: 'Host', newText: 'Other' }),
      ).rejects.toThrow(/read-only/)
    } finally {
      rmSync(skillDir, { recursive: true, force: true })
    }
  }, 60_000)

  it.skipIf(process.env.PILOT_TEST_WSL_SHUTDOWN !== '1')(
    'recovers after the distribution is shut down',
    async () => {
      const { execFileSync } = await import('node:child_process')

      execFileSync('wsl.exe', ['--shutdown'], { windowsHide: true })
      await new Promise((resolve) => setTimeout(resolve, 500))

      let state = backend.status()

      for (let attempt = 0; attempt < 50 && state.state !== 'unavailable'; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 100))
        state = backend.status()
      }

      expect(state.state).toBe('unavailable')

      const content = await backend.fs.readFile(location(pathOf('src/hello.txt')))

      expect(content.toString('utf8')).toBe('你好\nline2\n')
      expect(backend.status().state).toBe('ready')
    },
    120_000,
  )

  it('starts, reads and stops a background process over the remote backend', async () => {
    const started = await runTool('bash', {
      command: "printf 'started\\n'; sleep 30",
      background: true,
    })

    expect(textOf(started)).toContain('Started background process')

    let processes = listBackground(sessionId)

    for (let attempt = 0; attempt < 20 && processes.length === 0; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 50))
      processes = listBackground(sessionId)
    }

    expect(processes.length).toBe(1)

    const id = processes[0]!.id
    let output = ''

    for (let attempt = 0; attempt < 20 && !output.includes('started'); attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 50))
      output = outputBackground(id, { sessionId }).output
    }

    expect(output).toContain('started')
    const stopped = await stopBackground(id, sessionId)

    expect(['running', 'stopped', 'exited']).toContain(stopped.status)
  }, 60_000)
})
