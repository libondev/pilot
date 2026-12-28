import type { ToolHost } from './types.js'
import { randomUUID } from 'node:crypto'
import { afterEach, describe, expect, it } from 'vite-plus/test'
import { setBackgroundStartWindowForTest, stopAllBackground } from '../background/registry.js'
import { backgroundModule } from './background.js'
import { builtinModules } from './builtins.js'

const cwd = process.cwd()

const hostOf = (sessionId: string): ToolHost => ({
  sessionId,
  cwd,
  env: {},
  roots: [],
  resolvePath: (path) => ({
    path: path,
    location: { connectionId: 'local', path: path },
    note: null,
  }),
  notify: () => {},
  ask: async () => ({}),
  setTodos: () => {},
})

const textOf = (result: { content: readonly { type: string; text?: string }[] }) =>
  result.content.map((block) => block.text ?? '').join('\n')

const bashModule = builtinModules.find((module) => module.name === 'bash')!

afterEach(async () => {
  setBackgroundStartWindowForTest()
  await stopAllBackground()
}, 20_000)

describe('bash background mode', () => {
  it('advertises background without breaking a normal command', async () => {
    const host = hostOf(randomUUID())
    const tool = bashModule.create(host)
    const properties = (tool.parameters as { properties?: Record<string, unknown> }).properties

    expect(properties?.background).toBeTruthy()

    const result = await tool.execute('call-1', { command: 'echo hello' })
    expect(textOf(result)).toContain('hello')

    const listed = await backgroundModule.create(host).execute('call-2', { action: 'list' })
    expect(textOf(listed)).toContain('No background processes.')
  }, 20_000)

  it('starts a background process, lists, reads and stops it through the background tool', async () => {
    const host = hostOf(randomUUID())
    const bash = bashModule.create(host)
    const background = backgroundModule.create(host)

    const started = await bash.execute('call-1', {
      command: `node -e "console.log('listening on http://localhost:4173/');setInterval(()=>{},1000)"`,
      background: true,
    })
    const startText = textOf(started)

    expect(startText).toContain('Started background process bg-')
    expect(startText).not.toContain('exit code')
    const id = /bg-\d+/.exec(startText)?.[0]
    expect(id).toBeTruthy()

    const listed = await background.execute('call-2', { action: 'list' })
    expect(textOf(listed)).toContain(id!)
    expect(textOf(listed)).toContain('running')

    const output = await background.execute('call-3', { action: 'output', id: id!, lines: 10 })
    expect(textOf(output)).toContain('http://localhost:4173/')

    const stopped = await background.execute('call-4', { action: 'stop', id: id! })
    expect(textOf(stopped)).toContain('Stopped')

    const missing = await background.execute('call-5', { action: 'output', id: 'bg-999999' })
    expect(missing.isError).toBe(true)
    expect(textOf(missing)).toContain('Unknown background process')
  }, 20_000)

  it('reports a command that exits during the startup window with its code and output', async () => {
    const host = hostOf(randomUUID())
    const bash = bashModule.create(host)

    setBackgroundStartWindowForTest({ graceMs: 10_000, settleMs: 2_000 })

    const result = await bash.execute('call-1', {
      command: `node -e "console.error('port in use'); process.exit(1)"`,
      background: true,
    })

    expect(result.isError).toBe(true)
    expect(textOf(result)).toContain('exited')
    expect(textOf(result)).toContain('port in use')
  }, 20_000)
})
