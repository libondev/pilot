import type { BrowserPanelState } from '../../../shared/ipc/ipc-api.js'
import type { BrowserWindow } from 'electron'
import { afterEach, expect, it, vi } from 'vite-plus/test'
import { ipcChannels } from '../../../shared/ipc/channels.js'
import { createConsoleCapture, createNetworkCapture } from './capture.js'
import {
  disposeBrowser,
  openTabs,
  registerBrowser,
  setBrowserBackdrop,
  showTab,
  sweepIdleTabs,
  tabs,
} from './tabs.js'
import { idleTabMs } from './types.js'

type Handler = (event: unknown, value: unknown) => void
const handlers = new Map<string, Handler>()

const mocks = vi.hoisted(() => ({
  active: undefined as string | undefined,
  host: {
    isDestroyed: () => false,
    webContents: {
      id: 7,
      isDestroyed: () => false,
      send: vi.fn(),
      on: vi.fn(),
    },
  },
}))

vi.mock('electron', () => ({
  BrowserWindow: { fromWebContents: () => mocks.host },
  ipcMain: {
    handle: (channel: string, handler: Handler) => handlers.set(channel, handler),
    on: (channel: string, handler: Handler) => handlers.set(channel, handler),
  },
}))
vi.mock('../chat-broadcast.js', () => ({ activeSessionOf: () => mocks.active }))

const stubTab = (id: string, sessionId: string, listed = false) => {
  tabs.set(id, {
    id,
    sessionId,
    listed,
    touchedAt: Date.now(),
    popups: [],
    refused: '',
    console: createConsoleCapture(),
    network: createNetworkCapture(),
    downloads: [],
  })
}

const host = () => mocks.host as unknown as BrowserWindow

const call = (channel: string, value?: unknown) =>
  (handlers.get(channel) as (event: unknown, value: unknown) => unknown)(
    { sender: mocks.host.webContents },
    value,
  ) as BrowserPanelState

const current = () => call(ipcChannels.browser.current)
const share = (id: string) => call(ipcChannels.browser.share, id)

afterEach(() => {
  disposeBrowser()
  mocks.active = undefined
  vi.useRealTimers()
})

it('starts the idle timeout when a visible tab is switched away or hidden', () => {
  vi.useFakeTimers()
  registerBrowser({ host: () => null })
  for (const id of ['reading', 'next', 'idle']) {
    stubTab(id, 'chat')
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

it('reports a tab as shared only in the conversation that owns it', () => {
  registerBrowser({ host })
  stubTab('page', 'a')

  mocks.active = 'a'
  expect(current().tabs.find((tab) => tab.tab === 'page')).toMatchObject({ shared: true })

  mocks.active = 'b'
  expect(current().tabs.find((tab) => tab.tab === 'page')).toMatchObject({ shared: false })

  mocks.active = undefined
  expect(current()).toMatchObject({ canShare: false })
})

it('hands the tab to the conversation on screen and takes it back from it', () => {
  registerBrowser({ host })
  stubTab('page', 'panel')

  mocks.active = 'a'
  expect(share('page').tabs.find((tab) => tab.tab === 'page')).toMatchObject({ shared: true })
  expect(openTabs('a')).toMatchObject({ active: 'page' })

  mocks.active = 'b'
  expect(share('page').tabs.find((tab) => tab.tab === 'page')).toMatchObject({ shared: true })
  expect(openTabs('a')).toMatchObject({ active: null, tabs: [] })
  expect(openTabs('b')).toMatchObject({ active: 'page' })

  share('page')
  expect(openTabs('b')).toMatchObject({ active: null, tabs: [] })
  expect(tabs.get('page')?.sessionId).toBe('panel')
})

it('keeps background agent tabs out of the panel strip until shown', () => {
  registerBrowser({ host })
  stubTab('user', 'panel', true)
  stubTab('agent', 'a')

  const state = current()
  expect(state.tabs.find((tab) => tab.tab === 'user')).toMatchObject({ listed: true })
  expect(state.tabs.find((tab) => tab.tab === 'agent')).toMatchObject({ listed: false })

  showTab('a', 'agent')
  expect(tabs.get('agent')?.listed).toBe(true)
})

it('reveals the conversation’s background tab when the composer asks', () => {
  registerBrowser({ host })
  stubTab('agent', 'a')
  mocks.active = 'a'
  mocks.host.webContents.send.mockClear()

  call(ipcChannels.browser.show)

  expect(tabs.get('agent')?.listed).toBe(true)
  expect(mocks.host.webContents.send).toHaveBeenCalledWith(ipcChannels.browser.reveal, 'agent')
})

it('paints open guest pages and popup windows with the new backdrop', () => {
  const sendCommand = vi.fn().mockResolvedValue(undefined)
  const setBackgroundColor = vi.fn()
  const page = {
    window: {
      isDestroyed: () => false,
      destroy: vi.fn(),
      setBackgroundColor,
      webContents: { isDestroyed: () => false, debugger: { isAttached: () => true, sendCommand } },
    },
  }

  tabs.set('popup', {
    id: 'popup',
    sessionId: 'panel',
    listed: false,
    touchedAt: Date.now(),
    popups: [],
    refused: '',
    console: createConsoleCapture(),
    network: createNetworkCapture(),
    downloads: [],
    ...page,
  } as never)

  setBrowserBackdrop('#123456')

  expect(setBackgroundColor).toHaveBeenCalledWith('#123456')
  expect(sendCommand).toHaveBeenCalledWith('Emulation.setDefaultBackgroundColorOverride', {
    color: { r: 0x12, g: 0x34, b: 0x56, a: 1 },
  })
})
