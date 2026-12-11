import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it, vi } from 'vite-plus/test'
import { ipcChannels } from '../../shared/ipc/channels.js'
import { setDataDirForTest } from '../../shared/storage/json-file.js'

const home = mkdtempSync(join(tmpdir(), 'pilot-ipc-returns-'))
setDataDirForTest(home)

type Handler = (event: unknown, ...args: unknown[]) => unknown

const handlers = new Map<string, Handler>()

vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, handler: Handler) => {
      handlers.set(channel, handler)
    },
    on: () => undefined,
  },
  shell: { openPath: async () => '' },
}))

vi.mock('./log.js', () => ({
  logError: () => undefined,
  logInfo: () => undefined,
  logWarn: () => undefined,
}))

vi.mock('./broadcast.js', () => ({
  broadcastToWindows: () => undefined,
}))

vi.mock('./hooks/emit.js', () => ({
  emitConfigChange: () => undefined,
}))

const settingGet = async () => {
  const { registerSettings } = await import('./settings.js')

  registerSettings()

  const handler = handlers.get(ipcChannels.settings.get)

  expect(handler).toBeTypeOf('function')

  return handler!({}, undefined)
}

const modelsGet = async () => {
  const { registerModelProviders } = await import('./model-providers.js')

  registerModelProviders()

  const handler = handlers.get(ipcChannels.models.get)

  expect(handler).toBeTypeOf('function')

  return handler!({}, undefined)
}

const agentsList = async () => {
  const { registerAgents } = await import('./agents.js')

  registerAgents()

  const handler = handlers.get(ipcChannels.agents.list)

  expect(handler).toBeTypeOf('function')

  return handler!({}, [])
}

afterAll(() => {
  setDataDirForTest(undefined)
  rmSync(home, { recursive: true, force: true })
})

describe('ipc handler return shapes', () => {
  it('settings.get returns a FileState with a value object and a nullable error string', async () => {
    const result = (await settingGet()) as { value: unknown; error: unknown }

    expect(result).toBeTypeOf('object')
    expect(result.value).toBeTypeOf('object')
    expect(result.error === null || typeof result.error === 'string').toBe(true)
  })

  it('models.get returns providers as an array plus a nullable error', async () => {
    const result = (await modelsGet()) as { providers: unknown; error: unknown }

    expect(Array.isArray(result.providers)).toBe(true)
    expect(result.error === null || typeof result.error === 'string').toBe(true)
  })

  // Filesystem scan under shared-worker parallel load: the default 5s is not always enough.
  it('agents.list returns an array of rows', async () => {
    const result = (await agentsList()) as unknown[]

    expect(Array.isArray(result)).toBe(true)
    for (const row of result) {
      expect(row).toBeTypeOf('object')
    }
  }, 20_000)
})
