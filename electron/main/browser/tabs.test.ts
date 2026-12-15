import { afterEach, expect, it, vi } from 'vite-plus/test'
import { ipcChannels } from '../../../shared/ipc/channels.js'
import { createConsoleCapture, createNetworkCapture } from './capture.js'
import { disposeBrowser, registerBrowser, sweepIdleTabs, tabs } from './tabs.js'
import { idleTabMs } from './types.js'

type Handler = (event: unknown, value: unknown) => void
const handlers = new Map<string, Handler>()

vi.mock('electron', () => ({
  BrowserWindow: { fromWebContents: () => null },
  ipcMain: {
    handle: (channel: string, handler: Handler) => handlers.set(channel, handler),
    on: (channel: string, handler: Handler) => handlers.set(channel, handler),
  },
}))
vi.mock('../chat-run.js', () => ({ activeSessionOf: () => undefined }))

afterEach(() => {
  disposeBrowser()
  vi.useRealTimers()
})

it('starts the idle timeout when a visible tab is switched away or hidden', () => {
  vi.useFakeTimers()
  registerBrowser({ host: () => null })
  for (const id of ['reading', 'next', 'idle']) {
    tabs.set(id, {
      id,
      sessionId: 'chat',
      touchedAt: Date.now(),
      popups: [],
      refused: '',
      console: createConsoleCapture(),
      network: createNetworkCapture(),
      downloads: [],
    })
  }

  const select = handlers.get(ipcChannels.browser.select)!
  const visible = handlers.get(ipcChannels.browser.visible)!
  select({}, 'reading')
  visible({}, true)
  vi.setSystemTime(Date.now() + idleTabMs)
  select({}, 'next')
  sweepIdleTabs()
  expect([...tabs.keys()]).toEqual(['reading', 'next'])

  vi.setSystemTime(Date.now() + idleTabMs)
  sweepIdleTabs()
  expect([...tabs.keys()]).toEqual(['next'])

  visible({}, false)
  sweepIdleTabs()
  expect(tabs.size).toBe(1)
  sweepIdleTabs(Date.now() + idleTabMs)
  expect(tabs.size).toBe(0)
})
