import type { NamedRoot } from '../../../shared/chat/workspace-labels.js'
import type { CodespaceConnection } from '../../../shared/workspace/connections.js'
import type { ToolHost } from '../tools/types.js'
import type { WorkspaceBackend } from './types.js'
import type { AgentTool, AgentToolResult } from '@earendil-works/pi-agent-core'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { get } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vite-plus/test'
import { setDataDirForTest } from '../../../shared/storage/json-file.js'
import { findModule } from '../tools/find.js'

const enabled = process.env.PILOT_TEST_CODESPACE === '1'
const codespaceName = process.env.PILOT_TEST_CODESPACE_NAME?.trim() || ''

const waitFor = async (check: () => boolean, timeout = 15_000) => {
  const started = Date.now()

  while (!check()) {
    if (Date.now() - started > timeout) {
      throw new Error('timed out waiting for the condition')
    }

    await new Promise((resolve) => setTimeout(resolve, 100))
  }
}

const fetchText = (url: string): Promise<string> =>
  new Promise((resolve, reject) => {
    get(url, { agent: false }, (response) => {
      let body = ''
      response.setEncoding('utf8')
      response.on('data', (chunk: string) => {
        body += chunk
      })
      response.on('end', () => resolve(body))
    }).on('error', reject)
  })

const textOf = (result: AgentToolResult<unknown>): string =>
  result.content
    .filter((block) => block.type === 'text')
    .map((block) => (block.type === 'text' ? block.text : ''))
    .join('\n')

describe.skipIf(!enabled)('Codespace workspace integration', () => {
  const sessionId = randomUUID()
  const connectionId = `codespace:${codespaceName}`
  const dataHome = mkdtempSync(join(tmpdir(), 'pilot-m6-'))
  let backend: WorkspaceBackend
  let root = ''
  let host: ToolHost
  let tools: Map<string, AgentTool<any>>
  let closeChatDatabase: () => void
  let removeWorkspaceConnection: (id: string) => void
  let hasRg = false
  let connection: CodespaceConnection

  const location = (path: string) => ({ connectionId, path })
  const pathOf = (relative: string) => (relative ? `${root}/${relative}` : root)

  beforeAll(async () => {
    expect(codespaceName).toBeTruthy()
    setDataDirForTest(dataHome)
    const { saveStoredConnection } = await import('../../../shared/workspace/connection-store.js')
    const db = await import('../../../shared/chat/chat-db.js')
    const registry = await import('./registry.js')
    const { listCodespaces, startCodespace } = await import('./transports/codespace.js')
    const { createPathResolver } = await import('../tools/paths.js')
    const { builtinModules } = await import('../tools/builtins.js')

    closeChatDatabase = db.closeChatDatabase
    removeWorkspaceConnection = registry.removeWorkspaceConnection
    connection = {
      id: connectionId,
      kind: 'codespace',
      name: 'pilot',
      codespace: codespaceName,
    }

    saveStoredConnection(connection)

    const listing = await listCodespaces()

    expect(listing.status).toBe('ok')
    expect(listing.codespaces.map((entry) => entry.name)).toContain(codespaceName)

    backend = registry.workspaceBackend(connectionId)
    let state = await registry.ensureWorkspaceConnection(connectionId)

    if (state.state !== 'ready') {
      expect(state).toMatchObject({ state: 'unavailable', reason: 'codespace_stopped' })
      await startCodespace(connection)
      registry.resetWorkspaceConnection(connectionId)
      backend = registry.workspaceBackend(connectionId)
      state = await registry.ensureWorkspaceConnection(connectionId)
    }

    expect(state.state).toBe('ready')

    const home = state.state === 'ready' ? state.home : ''

    root = `${home}/.cache/pilot-m6-${randomUUID()}`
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
  }, 300_000)

  afterAll(async () => {
    if (root && backend?.status().state === 'ready') {
      await backend.fs.remove(location(root), { recursive: true }).catch(() => undefined)
    }

    removeWorkspaceConnection?.(connectionId)
    closeChatDatabase?.()
    setDataDirForTest(undefined)
    rmSync(dataHome, { recursive: true, force: true })
  }, 60_000)

  const runTool = async (name: string, args: unknown) => {
    const tool = tools.get(name)
    expect(tool, `missing tool ${name}`).toBeDefined()
    return tool!.execute('call-1', args, undefined)
  }

  it('runs read, write, edit, ls, bash, grep and find inside the codespace', async () => {
    const written = await runTool('write', { path: 'src/demo.txt', content: '你好\nline2\n' })

    expect(textOf(written)).toBe(`Successfully wrote to ${pathOf('src/demo.txt')}`)
    expect((await backend.fs.stat(location(pathOf('src/demo.txt')))).mode & 0o777).toBe(0o644)
    expect(textOf(await runTool('read', { path: 'src/demo.txt' }))).toBe('你好\nline2\n')

    const script = await runTool('write', {
      path: 'scripts/run.sh',
      content: '#!/bin/sh\necho hi\n',
    })

    expect(textOf(script)).toContain('Successfully wrote to')
    expect((await backend.fs.stat(location(pathOf('scripts/run.sh')))).mode & 0o777).toBe(0o755)

    const edited = await runTool('edit', {
      path: 'src/demo.txt',
      edits: [{ oldText: 'line2', newText: 'line3' }],
    })

    expect(textOf(edited)).toContain(pathOf('src/demo.txt'))
    expect((await backend.fs.readFile(location(pathOf('src/demo.txt')))).toString('utf8')).toBe(
      '你好\nline3\n',
    )

    const listed = textOf(await runTool('ls', { path: 'src' }))

    expect(listed.split('\n')).toContain('demo.txt')

    const bash = await runTool('bash', {
      command: "pwd; uname -s; printf 'ok\\n'",
    })

    expect(bash.isError).toBeFalsy()
    expect(textOf(bash)).toContain(root)
    expect(textOf(bash)).toContain('Linux')
    expect(textOf(bash)).toContain('ok')

    if (hasRg) {
      const matched = textOf(
        await runTool('grep', { pattern: 'line3', path: 'src', glob: '*.txt' }),
      )

      expect(matched).toContain('demo.txt:2:')
    } else {
      const missing = await runTool('grep', { pattern: 'line3', path: 'src' }).catch(
        (error) => error,
      )

      expect(String(missing?.message ?? missing)).toMatch(/ripgrep \(rg\) is not available/)
    }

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
  }, 120_000)

  it('forwards a codespace background server URL to a reachable loopback link', async () => {
    const { backgroundReminderOf, listBackground, startBackground, stopBackground } =
      await import('../background/registry.js')
    const { closePortForwardsForConnection } = await import('./port-forward.js')
    const session = randomUUID()
    const serverCode =
      "const http=require('http');const s=http.createServer((q,r)=>r.end('forwarded-ok'));s.listen(0,'127.0.0.1',()=>console.log('Local: http://localhost:'+s.address().port))"
    const started = await startBackground({
      sessionId: session,
      connectionId,
      cwd: root,
      command: `node -e "${serverCode}"`,
    })

    expect(started.process.status).toBe('running')

    try {
      await waitFor(() => {
        const url = listBackground(session)[0]?.url

        return typeof url === 'string' && /^http:\/\/127\.0\.0\.1:\d+$/.test(url)
      }, 40_000)

      const url = listBackground(session)[0]!.url!

      expect(await fetchText(url)).toBe('forwarded-ok')
      expect(backgroundReminderOf(session)).toMatch(/— http:\/\/localhost:\d+/)
      expect(connection.id).toBe(connectionId)
    } finally {
      await stopBackground(started.process.id, session).catch(() => undefined)
      closePortForwardsForConnection(connectionId)
    }
  }, 120_000)

  it('stops a running codespace and returns a stopped state through the registry', async () => {
    const { stopCodespace, listCodespaces, isCodespaceStoppedState } =
      await import('./transports/codespace.js')
    const registry = await import('./registry.js')

    expect(registry.runningCodespaceConnections().map((entry) => entry.id)).toContain(connectionId)

    if (root) {
      await backend.fs.remove(location(root), { recursive: true }).catch(() => undefined)
      root = ''
    }

    await stopCodespace(connection)

    const listing = await listCodespaces()

    expect(listing.status).toBe('ok')
    expect(
      listing.codespaces.some(
        (entry) => entry.name === codespaceName && isCodespaceStoppedState(entry.state),
      ),
    ).toBe(true)

    registry.resetWorkspaceConnection(connectionId, {
      state: 'unavailable',
      reason: 'codespace_stopped',
      message: 'stopped',
    })

    expect(registry.workspaceConnectionState(connectionId)).toMatchObject({
      state: 'unavailable',
      reason: 'codespace_stopped',
    })
    expect(registry.runningCodespaceConnections().map((entry) => entry.id)).not.toContain(
      connectionId,
    )

    const ensured = await registry.ensureWorkspaceConnection(connectionId)

    expect(ensured).toMatchObject({ state: 'unavailable', reason: 'codespace_stopped' })
  }, 120_000)
})
