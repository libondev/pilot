import type { NamedRoot } from '../../../shared/chat/workspace-labels.js'
import type { SshConnection } from '../../../shared/workspace/connections.js'
import type { ToolHost } from '../tools/types.js'
import type { WorkspaceBackend } from './types.js'
import type { AgentTool, AgentToolResult } from '@earendil-works/pi-agent-core'
import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { get } from 'node:http'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vite-plus/test'
import { setDataDirForTest } from '../../../shared/storage/json-file.js'
import { findModule } from '../tools/find.js'

const enabled = process.env.PILOT_TEST_SSH_CODESPACE === '1'
const codespaceName = process.env.PILOT_TEST_SSH_CODESPACE_NAME?.trim() || ''

const textOf = (result: AgentToolResult<unknown>): string =>
  result.content
    .filter((block) => block.type === 'text')
    .map((block) => (block.type === 'text' ? block.text : ''))
    .join('\n')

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

const expandPath = (value: string) => {
  if (value === '~') {
    return homedir()
  }

  if (value.startsWith('~/') || value.startsWith('~\\')) {
    return join(homedir(), value.slice(2))
  }

  return value
}

describe.skipIf(!enabled)('SSH adapter through Codespace ProxyCommand integration', () => {
  const sessionId = randomUUID()
  const connectionId = 'ssh:codespace-integration'
  const dataHome = mkdtempSync(join(tmpdir(), 'pilot-ssh-gh-'))
  const knownHostsFile = join(dataHome, 'known_hosts')
  let previousKnownHosts: string | undefined
  let connection: SshConnection
  let backend: WorkspaceBackend
  let root = ''
  let host: ToolHost
  let tools: Map<string, AgentTool<any>>
  let closeChatDatabase: () => void
  let removeWorkspaceConnection: (id: string) => void
  let hasRg = false

  const location = (path: string) => ({ connectionId, path })
  const pathOf = (relative: string) => (relative ? `${root}/${relative}` : root)

  beforeAll(async () => {
    expect(codespaceName).toBeTruthy()
    setDataDirForTest(dataHome)
    previousKnownHosts = process.env.PILOT_SSH_KNOWN_HOSTS
    process.env.PILOT_SSH_KNOWN_HOSTS = knownHostsFile

    const { saveStoredConnection } = await import('../../../shared/workspace/connection-store.js')
    const db = await import('../../../shared/chat/chat-db.js')
    const registry = await import('./registry.js')
    const { ghExecutable } = await import('./transports/codespace.js')
    const { fetchSshHostKeys, trustSshHostKeys } = await import('./transports/ssh.js')
    const { createPathResolver } = await import('../tools/paths.js')
    const { builtinModules } = await import('../tools/builtins.js')

    closeChatDatabase = db.closeChatDatabase
    removeWorkspaceConnection = registry.removeWorkspaceConnection

    const config = spawnSync(
      ghExecutable(),
      ['codespace', 'ssh', '-c', codespaceName, '--config'],
      { encoding: 'utf8', windowsHide: true },
    )

    expect(config.status, config.stderr || config.stdout).toBe(0)

    let fields: Record<string, string> | undefined

    for (const block of config.stdout.split(/\r?\n(?=Host\s+)/)) {
      const lines = block
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean)
      const hostLine = lines.find((line) => /^Host\s+/i.test(line))

      if (!hostLine) {
        continue
      }

      const parsed: Record<string, string> = {
        host:
          hostLine
            .replace(/^Host\s+/i, '')
            .trim()
            .split(/\s+/)[0] ?? '',
      }

      for (const line of lines.slice(1)) {
        const match = /^([A-Za-z]+)(?:\s*=\s*|\s+)(.*)$/.exec(line)

        if (match?.[1] && match[2] !== undefined) {
          parsed[match[1].toLowerCase()] = match[2].trim()
        }
      }

      if (parsed.proxycommand?.includes(codespaceName)) {
        fields = parsed
        break
      }
    }

    expect(fields?.host).toBeTruthy()
    expect(fields?.user).toBeTruthy()
    expect(fields?.proxycommand).toBeTruthy()
    expect(fields?.identityfile).toBeTruthy()

    connection = {
      id: connectionId,
      kind: 'ssh',
      name: 'codespace ssh test',
      host: fields!.host!,
      port: fields!.port ? Number(fields!.port) : 22,
      user: fields!.user!,
      auth: { kind: 'key', keyPath: expandPath(fields!.identityfile!) },
      proxyCommand: fields!.proxycommand!,
    }

    saveStoredConnection(connection)

    const keys = await fetchSshHostKeys(connection)

    expect(keys.keys.length).toBeGreaterThan(0)

    await trustSshHostKeys(connection)

    backend = registry.workspaceBackend(connectionId)
    const state = await registry.ensureWorkspaceConnection(connectionId)

    expect(state.state).toBe('ready')

    const home = state.state === 'ready' ? state.home : ''

    root = `${home}/.cache/pilot-ssh-${randomUUID()}`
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
  }, 180_000)

  afterAll(async () => {
    if (root && backend?.status().state === 'ready') {
      await backend.fs.remove(location(root), { recursive: true }).catch(() => undefined)
    }

    removeWorkspaceConnection?.(connectionId)
    closeChatDatabase?.()
    setDataDirForTest(undefined)

    if (previousKnownHosts === undefined) {
      delete process.env.PILOT_SSH_KNOWN_HOSTS
    } else {
      process.env.PILOT_SSH_KNOWN_HOSTS = previousKnownHosts
    }

    rmSync(dataHome, { recursive: true, force: true })
  }, 60_000)

  const runTool = async (name: string, args: unknown) => {
    const tool = tools.get(name)
    expect(tool, `missing tool ${name}`).toBeDefined()
    return tool!.execute('call-1', args, undefined)
  }

  it('connects through OpenSSH + ProxyCommand for helper, tools and port forwarding', async () => {
    const written = await runTool('write', { path: 'src/demo.txt', content: 'ssh-line\n' })

    expect(textOf(written)).toContain(pathOf('src/demo.txt'))
    expect(textOf(await runTool('read', { path: 'src/demo.txt' }))).toBe('ssh-line\n')

    const edited = await runTool('edit', {
      path: 'src/demo.txt',
      edits: [{ oldText: 'ssh-line', newText: 'ssh-edited' }],
    })

    expect(textOf(edited)).toContain(pathOf('src/demo.txt'))

    const bash = await runTool('bash', { command: "pwd; uname -s; printf 'ok\\n'" })

    expect(bash.isError).toBeFalsy()
    expect(textOf(bash)).toContain(root)
    expect(textOf(bash)).toContain('Linux')
    expect(textOf(bash)).toContain('ok')

    if (hasRg) {
      const matched = textOf(await runTool('grep', { pattern: 'ssh-edited', path: 'src' }))

      expect(matched).toContain('demo.txt:1:')
    }

    await backend.exec.capture(connectionId, {
      cwd: root,
      mode: 'argv',
      program: 'git',
      args: ['init', '--quiet'],
    })
    await backend.fs.writeFile(location(pathOf('src/found.ts')), Buffer.from('found'))

    const found = textOf(await runTool('find', { pattern: '*.ts', path: '.' }))

    expect(found).toContain('src/found.ts')

    const { closePortForwardsForConnection, forwardRemoteUrl } = await import('./port-forward.js')
    const serverCode =
      "const http=require('http');const s=http.createServer((q,r)=>r.end('ssh-forwarded'));s.listen(0,'127.0.0.1',()=>console.log('PORT='+s.address().port))"
    const server = await backend.exec.spawn(connectionId, {
      cwd: root,
      mode: 'bash-login',
      command: `node -e "${serverCode}"`,
    })
    let output = ''
    const unsubscribe = server.onOutput((stream, chunk) => {
      if (stream === 'stdout') {
        output += chunk.toString('utf8')
      }
    })

    try {
      await waitFor(() => /PORT=\d+/.test(output), 15_000)
      const remotePort = Number(/PORT=(\d+)/.exec(output)![1])
      const url = await forwardRemoteUrl(
        connection,
        `http://localhost:${remotePort}`,
        AbortSignal.timeout(30_000),
      )

      expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/)
      expect(await fetchText(url)).toBe('ssh-forwarded')
    } finally {
      unsubscribe()
      await server.kill('TERM').catch(() => undefined)
      closePortForwardsForConnection(connectionId)
    }
  }, 120_000)
})
