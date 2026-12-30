import type { BrowserPanelState, BrowserTabState } from '../../../shared/ipc/ipc-api.js'
import type {
  BrowserWindow as BrowserWindowType,
  Event as ElectronEvent,
  WebContents,
  WebPreferences,
} from 'electron'
import { app, BrowserWindow, ipcMain, nativeTheme, session, webContents } from 'electron'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { isRecord } from '../../../shared/core/guards.js'
import { ipcChannels } from '../../../shared/ipc/channels.js'
import { activeSessionOf } from '../chat-broadcast.js'
import { logError } from '../log.js'
import { collect, createConsoleCapture, createNetworkCapture, redactUrl } from './capture.js'
import {
  absoluteUrl,
  attached,
  detachDebugger,
  isFileUrl,
  isHttpUrl,
  isOpenableUrl,
  loaded,
  send,
} from './cdp.js'
import {
  attachTimeoutMs,
  browserPreferences,
  idleSweepMs,
  idleTabMs,
  keyboardHandoverMs,
  maxTabsPerSession,
  panelSession,
  partition,
  popupViewport,
  type Tab,
} from './types.js'

export const tabs = new Map<string, Tab>()
const activeBySession = new Map<string, string>()
const watchedHosts = new Set<number>()

let counter = 0
let idleTimer: ReturnType<typeof setInterval> | null = null
let appWindowOf: (() => BrowserWindowType | null) | null = null
let host: BrowserWindowType | null = null
let hostBlurredAt = 0
let selected: string | null = null
let panelVisible = false
let sessionPrepared = false

// Identity by session, because a page can open a popup window Electron creates itself.
export const ownsBrowserContents = (contents: WebContents) =>
  contents.session === session.fromPartition(partition)

/** Locks down every `<webview>` attached by the app renderer to Pilot's browser partition and HTTP(S). */
export const guardBrowserWebview = (
  event: ElectronEvent,
  guestPreferences: WebPreferences,
  params: Record<string, string>,
) => {
  const src = params.src ?? ''
  const allowedSrc = src === '' || src === 'about:blank' || isOpenableUrl(src)

  if (params.partition !== partition || !allowedSrc) {
    event.preventDefault()

    return
  }

  delete guestPreferences.preload
  Object.assign(guestPreferences, browserPreferences)
}

const watchHost = (window: BrowserWindowType) => {
  const contents = window.webContents

  if (watchedHosts.has(contents.id)) {
    return
  }

  watchedHosts.add(contents.id)

  contents.on('blur', () => {
    hostBlurredAt = Date.now()
  })

  contents.on('focus', () => {
    hostBlurredAt = 0
  })
}

export const resolveHost = () => {
  if (host && !host.isDestroyed()) {
    return host
  }

  const next = appWindowOf?.() ?? null

  if (next && !next.isDestroyed()) {
    watchHost(next)
    host = next

    return next
  }

  return null
}

const adoptHost = (sender: WebContents) => {
  const window = BrowserWindow.fromWebContents(sender) ?? appWindowOf?.() ?? null

  if (!window || window.isDestroyed()) {
    return
  }

  watchHost(window)
  host = window
}

const liveContents = (tab: Tab) => {
  const contents = tab.window ? tab.window.webContents : tab.guest

  return contents && !contents.isDestroyed() ? contents : null
}

export const contentsOf = (tab: Tab) => {
  const contents = liveContents(tab)

  if (!contents) {
    throw new Error(`Tab ${tab.id} is gone. Use action "tabs" to see the open ones.`)
  }

  return contents
}

// Matches the right panel (--color-background-100) so a blank guest never flashes white in a dark theme.
const fallbackBackdrop = () => (nativeTheme.shouldUseDarkColors ? '#0a0a0a' : '#ffffff')
let backdrop: string | null = null

const rgbaOf = (value: string) => {
  const hex = value.replace(/^#/, '')
  const full = hex.length === 3 ? hex.replace(/./g, '$&$&') : hex

  if (!/^[0-9a-f]{6}(?:[0-9a-f]{2})?$/i.test(full)) {
    return null
  }

  return {
    r: parseInt(full.slice(0, 2), 16),
    g: parseInt(full.slice(2, 4), 16),
    b: parseInt(full.slice(4, 6), 16),
    a: 1,
  }
}

const backdropColor = () => backdrop ?? fallbackBackdrop()

const paintBackdrop = (contents: WebContents) => {
  const color = rgbaOf(backdropColor())

  if (!color || contents.isDestroyed()) {
    return
  }

  void send(contents, 'Emulation.setDefaultBackgroundColorOverride', { color }).catch((error) =>
    logError('browser', 'failed to set the page backdrop', error),
  )
}

/** Repaints blank guest pages and popup windows with the app's panel colour. */
export const setBrowserBackdrop = (color: string) => {
  if (!rgbaOf(color) || color === backdrop) {
    return
  }

  backdrop = color

  for (const tab of tabs.values()) {
    const contents = liveContents(tab)

    if (contents) {
      paintBackdrop(contents)
    }

    if (tab.window && !tab.window.isDestroyed()) {
      tab.window.setBackgroundColor(color)
    }
  }
}

const isPanelBackground = (tab: Tab) => !tab.window && (!panelVisible || selected !== tab.id)

export const withBackgroundFocus = async <T>(
  tab: Tab,
  contents: WebContents,
  run: () => Promise<T>,
) => {
  if (!isPanelBackground(tab)) {
    return run()
  }

  // Background guests report document.hasFocus() === false unless emulated; keep OS focus on Pilot.
  await send(contents, 'Emulation.setFocusEmulationEnabled', { enabled: true }).catch(
    () => undefined,
  )

  try {
    return await run()
  } finally {
    await send(contents, 'Emulation.setFocusEmulationEnabled', { enabled: false }).catch(
      () => undefined,
    )
  }
}

export const tabState = (tab: Tab) => {
  const contents = liveContents(tab)

  return {
    tab: tab.id,
    url: contents?.getURL() ?? '',
    title: contents?.getTitle() ?? '',
    visible: tab.window ? Boolean(tab.window.isVisible()) : panelVisible && selected === tab.id,
  }
}

const stateOf = (tab: Tab, activeSessionId: string | null): BrowserTabState => {
  const contents = liveContents(tab)

  return {
    tab: tab.id,
    // Show the destination immediately while navigation is still in flight.
    url: tab.pendingUrl ?? contents?.getURL() ?? '',
    title: contents?.getTitle() ?? '',
    loading: contents ? contents.isLoading() : Boolean(tab.attaching),
    canGoBack: contents ? contents.navigationHistory.canGoBack() : false,
    canGoForward: contents ? contents.navigationHistory.canGoForward() : false,
    listed: tab.listed,
    shared: tab.sessionId !== panelSession && tab.sessionId === activeSessionId,
  }
}

const activeSessionOfHost = () => {
  if (!host || host.isDestroyed() || host.webContents.isDestroyed()) {
    return null
  }

  return activeSessionOf(host.webContents.id)
}

const panelState = (): BrowserPanelState => {
  const activeSessionId = activeSessionOfHost()

  return {
    active: selected,
    canShare: Boolean(activeSessionId),
    tabs: [...tabs.values()]
      .filter((tab) => !tab.window)
      .map((tab) => stateOf(tab, activeSessionId)),
  }
}

export const pushState = () => {
  if (host && !host.isDestroyed() && !host.webContents.isDestroyed()) {
    host.webContents.send(ipcChannels.browser.state, panelState())
  }
}

const tabOf = (id: string, sessionId?: string) => {
  const tab = tabs.get(id)

  if (!tab || tab.window?.isDestroyed()) {
    throw new Error(`Tab ${id} is not open. Use action "tabs" to see the open ones.`)
  }

  if (sessionId && tab.sessionId !== sessionId) {
    throw new Error(`Tab ${id} belongs to another conversation.`)
  }

  return tab
}

const pinpoint = (sessionId: string, id?: string) => {
  if (id) {
    return tabOf(id, sessionId)
  }

  const active = activeBySession.get(sessionId)

  if (active) {
    return tabOf(active, sessionId)
  }

  throw new Error(
    'No tab is open in this conversation. Use action "navigate" with a URL: it opens one.',
  )
}

export const targetOf = (sessionId: string, id?: string) => {
  const tab = pinpoint(sessionId, id)

  tab.touchedAt = Date.now()

  return tab
}

const usable = (tab: Tab) => Boolean(liveContents(tab) || tab.attaching)

const cancelAttach = (tab: Tab, reason: string) => {
  if (!tab.attaching) {
    return
  }

  const pending = tab.attaching

  delete tab.attaching
  clearTimeout(pending.timer)
  pending.reject(new Error(reason))
}

const waitForGuest = (tab: Tab): Promise<WebContents> => {
  const existing = liveContents(tab)

  if (existing) {
    return Promise.resolve(existing)
  }

  if (tab.window) {
    return Promise.reject(
      new Error(`Tab ${tab.id} is gone. Use action "tabs" to see the open ones.`),
    )
  }

  if (tab.attaching) {
    return tab.attaching.promise
  }

  if (!resolveHost()) {
    return Promise.reject(
      new Error('The Pilot window is not open, so the browser tab could not be created.'),
    )
  }

  let resolve!: (contents: WebContents) => void
  let reject!: (error: Error) => void
  const promise = new Promise<WebContents>((res, rej) => {
    resolve = res
    reject = rej
  })
  const timer = setTimeout(() => {
    if (tab.attaching?.promise === promise) {
      delete tab.attaching
      reject(new Error(`Timed out waiting for browser tab ${tab.id} to attach.`))
    }
  }, attachTimeoutMs)

  tab.attaching = { promise, resolve, reject, timer }
  pushState()

  return promise
}

const downloadPath = (name: string) => {
  const folder = app.getPath('downloads')
  const safe =
    name
      .replace(/[<>:"/\\|?*]/g, '_')
      .replace(/\p{Cc}/gu, '_')
      .trim() || 'download'
  const dot = safe.lastIndexOf('.')
  const stem = dot > 0 ? safe.slice(0, dot) : safe
  const extension = dot > 0 ? safe.slice(dot) : ''

  let target = join(folder, safe)

  for (let index = 1; existsSync(target) && index < 1000; index += 1) {
    target = join(folder, `${stem} (${index})${extension}`)
  }

  return target
}

const prepareSession = (contents: WebContents) => {
  const targetSession = contents.session

  // Pages never get camera, geolocation, or notifications without explicit user setup.
  targetSession.setPermissionCheckHandler(() => false)
  targetSession.setPermissionRequestHandler((_webContents, _permission, callback) =>
    callback(false),
  )

  if (sessionPrepared) {
    return
  }

  sessionPrepared = true

  targetSession.on('will-download', (_event, item, initiator) => {
    const tab = initiator
      ? [...tabs.values()].find((entry) => liveContents(entry) === initiator)
      : undefined
    const target = downloadPath(item.getFilename())

    item.setSavePath(target)

    item.once('done', (_doneEvent, state) => {
      if (!tab || tabs.get(tab.id) !== tab) {
        return
      }

      tab.downloads.push({
        name: item.getFilename(),
        path: target,
        url: redactUrl(item.getURL()),
        state,
        bytes: item.getReceivedBytes(),
      })

      if (tab.downloads.length > 10) {
        tab.downloads.shift()
      }
    })
  })
}

const forgetTab = (tab: Tab) => {
  if (activeBySession.get(tab.sessionId) === tab.id) {
    const next = [...tabs.values()].find((entry) => entry.sessionId === tab.sessionId)

    if (next) {
      activeBySession.set(tab.sessionId, next.id)
    } else {
      activeBySession.delete(tab.sessionId)
    }
  }

  if (selected === tab.id) {
    selected = [...tabs.values()].find((entry) => !entry.window && entry.listed)?.id ?? null
    pushState()
  }
}

const destroyTab = (tab: Tab) => {
  cancelAttach(tab, `Tab ${tab.id} was closed.`)

  if (tab.window) {
    tabs.delete(tab.id)
    tab.window.destroy()

    return
  }

  detachDebugger(tab.guest, 'from closing tab')
  delete tab.guest
  tabs.delete(tab.id)
}

// Keep at most maxTabsPerSession active panel tabs per conversation, evicting the oldest unused one.
const enforceLimit = (sessionId: string) => {
  if (sessionId === panelSession) {
    return
  }

  const mine = [...tabs.values()].filter((tab) => tab.sessionId === sessionId && !tab.window)
  const evicted = mine
    .sort((a, b) => a.touchedAt - b.touchedAt)
    .slice(0, Math.max(0, mine.length - maxTabsPerSession))

  for (const tab of evicted) {
    destroyTab(tab)
    forgetTab(tab)
  }

  if (evicted.length > 0) {
    pushState()
  }
}

const reassignTab = (tab: Tab, sessionId: string) => {
  const previous = tab.sessionId

  if (previous === sessionId) {
    return
  }

  tab.sessionId = sessionId

  if (activeBySession.get(previous) === tab.id) {
    const next = [...tabs.values()].find((entry) => entry !== tab && entry.sessionId === previous)

    if (next) {
      activeBySession.set(previous, next.id)
    } else {
      activeBySession.delete(previous)
    }
  }

  if (sessionId === panelSession) {
    return
  }

  if (!activeBySession.has(sessionId)) {
    activeBySession.set(sessionId, tab.id)
  }

  enforceLimit(sessionId)
}

// A local page may move between local files; a remote page is never handed the filesystem.
const navigationAllowed = (contents: WebContents, url: string) => {
  if (isHttpUrl(url)) {
    return true
  }

  if (!isFileUrl(url)) {
    return false
  }

  const current = contents.getURL()

  return current === '' || current === 'about:blank' || isFileUrl(current)
}

const guardContents = (tab: Tab) => {
  const contents = contentsOf(tab)

  // Popups stay windows so window.opener survives for OAuth / sign-in flows.
  contents.setWindowOpenHandler((details) => {
    if (!navigationAllowed(contents, details.url)) {
      tab.refused = details.url

      return { action: 'deny' }
    }

    return {
      action: 'allow',
      overrideBrowserWindowOptions: {
        width: popupViewport.width,
        height: popupViewport.height,
        minWidth: 375,
        minHeight: 480,
        show: true,
        title: 'Pilot browser',
        backgroundColor: backdropColor(),
        webPreferences: browserPreferences,
      },
    }
  })

  contents.on('did-create-window', (window) => {
    const opened = adopt(tab.sessionId, { active: false, window })

    tab.popups.push(opened.id)
  })

  contents.on('will-navigate', (event, url) => {
    if (navigationAllowed(contents, url)) {
      return
    }

    event.preventDefault()
    tab.refused = url
  })

  contents.on('will-attach-webview', (event) => event.preventDefault())
  contents.on('page-title-updated', (_event, title) => {
    if (tab.window && !tab.window.isDestroyed()) {
      tab.window.setTitle(`${title || 'Pilot browser'} — ${tab.id}`)
    }

    pushState()
  })

  const clearPendingAndPush = () => {
    tab.pendingUrl = undefined
    pushState()
  }

  contents.on('did-start-loading', pushState)
  contents.on('did-stop-loading', clearPendingAndPush)
  contents.on('did-navigate', clearPendingAndPush)
  contents.on('did-navigate-in-page', clearPendingAndPush)
  contents.on('did-fail-load', clearPendingAndPush)

  // A page only keeps keyboard focus after a real click while shown; any unsolicited focus grab goes back to Pilot.
  contents.on('before-mouse-event', (_event, mouse) => {
    if (mouse.type === 'mouseDown' && !isPanelBackground(tab)) {
      tab.gesturedAt = Date.now()
    }
  })

  contents.on('focus', () => {
    const clicked = Date.now() - (tab.gesturedAt ?? 0) < keyboardHandoverMs
    const tookOver = Date.now() - hostBlurredAt < keyboardHandoverMs

    if (tookOver && !clicked && host && !host.isDestroyed()) {
      host.webContents.focus()
    }
  })

  prepareSession(contents)
}

const wire = (tab: Tab) => {
  const contents = contentsOf(tab)

  contents.debugger.on('message', (_event, method, params) => {
    try {
      collect(tab, method, params as Record<string, unknown>)
    } catch (error) {
      logError('browser', `failed to record ${method}`, error)
    }
  })

  guardContents(tab)
  attached(contents)
  paintBackdrop(contents)
}

const adopt = (
  sessionId: string,
  options: { id?: string; active: boolean; listed?: boolean; window?: BrowserWindowType },
) => {
  const id = options.id?.trim() || `t${++counter}`
  const tab: Tab = {
    id,
    sessionId,
    listed: options.listed ?? false,
    ...(options.window ? { window: options.window } : {}),
    popups: [],
    refused: '',
    touchedAt: Date.now(),
    console: createConsoleCapture(),
    network: createNetworkCapture(),
    downloads: [],
  }

  tabs.set(id, tab)

  if (options.window) {
    wire(tab)
    options.window.setMenuBarVisibility(false)
    options.window.on('closed', () => {
      if (tabs.get(id) === tab) {
        tabs.delete(id)
      }

      forgetTab(tab)
    })
  }

  if (options.active) {
    activeBySession.set(sessionId, id)
  }

  return tab
}

const createTab = async (options: { sessionId: string; id?: string; listed?: boolean }) => {
  const wanted = options.id?.trim()

  if (wanted && tabs.has(wanted)) {
    throw new Error(
      `Tab ${wanted} is already open. Pick another id, or use action "tabs" to see it.`,
    )
  }

  const tab = adopt(options.sessionId, {
    id: wanted,
    active: true,
    ...(options.listed ? { listed: true } : {}),
  })

  try {
    await waitForGuest(tab)
  } catch (error) {
    destroyTab(tab)
    forgetTab(tab)
    throw error
  }

  enforceLimit(options.sessionId)

  return tab
}

export const ensureTab = async (sessionId: string, id: string) => {
  const existing = tabs.get(id)

  if (existing && usable(existing)) {
    const owned = tabOf(id, sessionId)

    owned.touchedAt = Date.now()
    await waitForGuest(owned)

    return owned
  }

  return createTab({ sessionId, id })
}

export const ensureActiveTab = async (sessionId: string) => {
  const active = activeBySession.get(sessionId)
  const tab = active ? tabs.get(active) : undefined

  if (tab && usable(tab)) {
    tab.touchedAt = Date.now()
    await waitForGuest(tab)

    return tab
  }

  return createTab({ sessionId })
}

export const openTabs = (sessionId: string) => {
  const mine = [...tabs.values()].filter(
    (tab) => tab.sessionId === sessionId && !tab.window?.isDestroyed(),
  )

  return {
    active: activeBySession.get(sessionId) ?? null,
    tabs: mine.map((tab) => tabState(tab)),
  }
}

export const showTab = (sessionId: string, id?: string) => {
  const tab = targetOf(sessionId, id)

  if (tab.window) {
    tab.window.show()
    tab.window.focus()

    return tabState(tab)
  }

  selectPanelTab(tab.id)

  tab.listed = true

  const target = resolveHost()

  if (target) {
    target.webContents.send(ipcChannels.browser.reveal, tab.id)
  }

  pushState()

  return { ...tabState(tab), visible: Boolean(target) }
}

const touchShownTab = () => {
  const shown = selected ? tabs.get(selected) : undefined

  if (shown) {
    shown.touchedAt = Date.now()
  }
}

const selectPanelTab = (id: string) => {
  if (panelVisible) {
    touchShownTab()
  }

  selected = id
}

/** Closes background tabs nobody has touched for idleTabMs, releasing their renderers. */
export const sweepIdleTabs = (now = Date.now()) => {
  let closed = false

  for (const tab of Array.from(tabs.values())) {
    if (!isPanelBackground(tab) || now - tab.touchedAt < idleTabMs) {
      continue
    }

    // A page mid-attach has a pending promise its caller still awaits; the next sweep gets it.
    if (tab.attaching) {
      continue
    }

    destroyTab(tab)
    forgetTab(tab)
    closed = true
  }

  if (closed) {
    pushState()
  }
}

export const closeTab = (sessionId: string, id?: string) => {
  const tab = pinpoint(sessionId, id)

  destroyTab(tab)
  forgetTab(tab)
  pushState()

  return openTabs(sessionId)
}

export const closeTabsOfSession = (sessionId: string) => {
  for (const tab of Array.from(tabs.values())) {
    if (tab.sessionId !== sessionId) {
      continue
    }

    destroyTab(tab)
    forgetTab(tab)
  }

  pushState()
}

export const newTab = async (input: { sessionId: string; id?: string; url?: string }) => {
  const tab = input.id
    ? await ensureTab(input.sessionId, input.id)
    : await createTab({ sessionId: input.sessionId })

  if (input.url) {
    const contents = contentsOf(tab)
    const url = absoluteUrl(input.url)

    beginTabLoad(tab, url)
    await loaded(contents, url)
  }

  return tabState(tab)
}

export const selectTab = (sessionId: string, id: string) => {
  targetOf(sessionId, id)

  activeBySession.set(sessionId, id)

  return openTabs(sessionId)
}

export const beginTabLoad = (tab: Tab, url: string) => {
  const contents = contentsOf(tab)

  tab.popups = []
  tab.refused = ''
  tab.pendingUrl = url
  void contents.loadURL(url).catch(() => undefined)
}

const startNavigation = (tab: Tab, value: string) => {
  beginTabLoad(tab, absoluteUrl(value))
  pushState()
}

/** Registers the browser panel's IPC handlers against the main app window. */
export const registerBrowser = (options: { host: () => BrowserWindowType | null }) => {
  appWindowOf = options.host
  resolveHost()

  const shown = () => (selected ? tabs.get(selected) : undefined)

  // Prefer the shown user tab, then the newest user tab, else create a fresh user tab so chat tabs stay untouched.
  const ownTab = async () => {
    const current = shown()

    if (current && !current.window && current.sessionId === panelSession) {
      current.touchedAt = Date.now()
      await waitForGuest(current)
      current.listed = true

      return current
    }

    const mine = [...tabs.values()].filter(
      (tab) => tab.sessionId === panelSession && !tab.window && usable(tab),
    )
    const reusable = mine[mine.length - 1]

    if (reusable) {
      reusable.touchedAt = Date.now()
      await waitForGuest(reusable)
      reusable.listed = true

      return reusable
    }

    return createTab({ sessionId: panelSession, listed: true })
  }

  ipcMain.handle(ipcChannels.browser.current, (event) => {
    adoptHost(event.sender)

    if (!selected) {
      selected = [...tabs.values()].find((tab) => !tab.window && tab.listed)?.id ?? null
    }

    return panelState()
  })

  ipcMain.handle(ipcChannels.browser.open, async (event) => {
    adoptHost(event.sender)

    try {
      const tab = await createTab({ sessionId: panelSession, listed: true })
      selectPanelTab(tab.id)
    } catch (error) {
      logError('browser', 'the panel could not open a tab', error)
    }

    pushState()

    return panelState()
  })

  // The conversation's own tab stays hidden until asked for, then comes to the panel for the user
  ipcMain.handle(ipcChannels.browser.show, (event) => {
    adoptHost(event.sender)

    const sessionId = activeSessionOfHost()
    const activeId = sessionId ? activeBySession.get(sessionId) : undefined
    const mine = sessionId ? [...tabs.values()].filter((tab) => tab.sessionId === sessionId) : []
    const tab =
      mine.find((entry) => entry.id === activeId) ??
      mine.find((entry) => !entry.window) ??
      mine.at(-1)

    if (sessionId && tab) {
      showTab(sessionId, tab.id)
    }

    return panelState()
  })

  ipcMain.handle(ipcChannels.browser.go, async (event, value: unknown, options: unknown) => {
    adoptHost(event.sender)

    if (typeof value !== 'string' || !value.trim()) {
      return panelState()
    }

    try {
      const current = shown()
      let tab: Tab

      if (isRecord(options) && options.own === true) {
        tab = await ownTab()
      } else if (current && !current.window && usable(current)) {
        current.touchedAt = Date.now()
        await waitForGuest(current)
        tab = current
      } else {
        tab = await createTab({ sessionId: panelSession, listed: true })
      }

      selectPanelTab(tab.id)
      startNavigation(tab, value)
    } catch (error) {
      logError('browser', 'the panel could not open an address', error)
    }

    pushState()

    return panelState()
  })

  ipcMain.handle(ipcChannels.browser.back, (event) => {
    adoptHost(event.sender)

    const tab = shown()
    const contents = tab ? liveContents(tab) : null

    if (contents && contents.navigationHistory.canGoBack()) {
      contents.navigationHistory.goBack()
    }

    return panelState()
  })

  ipcMain.handle(ipcChannels.browser.forward, (event) => {
    adoptHost(event.sender)

    const tab = shown()
    const contents = tab ? liveContents(tab) : null

    if (contents && contents.navigationHistory.canGoForward()) {
      contents.navigationHistory.goForward()
    }

    return panelState()
  })

  ipcMain.handle(ipcChannels.browser.reload, (event) => {
    adoptHost(event.sender)

    const tab = shown()
    const contents = tab ? liveContents(tab) : null

    if (contents) {
      contents.reload()
    }

    return panelState()
  })

  ipcMain.handle(ipcChannels.browser.stop, (event) => {
    adoptHost(event.sender)

    const tab = shown()
    const contents = tab ? liveContents(tab) : null

    if (contents) {
      contents.stop()
    }
  })

  ipcMain.handle(ipcChannels.browser.select, (event, value: unknown) => {
    adoptHost(event.sender)

    const tab = typeof value === 'string' ? tabs.get(value) : undefined

    if (tab && !tab.window) {
      selectPanelTab(tab.id)
    }

    pushState()

    return panelState()
  })

  ipcMain.handle(ipcChannels.browser.close, (event, value: unknown) => {
    adoptHost(event.sender)

    const tab = typeof value === 'string' ? tabs.get(value) : undefined

    if (tab && !tab.window) {
      closeTab(tab.sessionId, tab.id)
    }

    return panelState()
  })

  ipcMain.handle(ipcChannels.browser.share, (event, value: unknown) => {
    adoptHost(event.sender)

    const tab = typeof value === 'string' ? tabs.get(value) : undefined
    const window = BrowserWindow.fromWebContents(event.sender)

    if (tab && !tab.window && window) {
      const active = activeSessionOf(window.webContents.id)

      if (active) {
        reassignTab(tab, tab.sessionId === active ? panelSession : active)
      }
    }

    pushState()

    return panelState()
  })

  ipcMain.on(ipcChannels.browser.attach, (event, tabId: unknown, wcId: unknown) => {
    adoptHost(event.sender)

    if (
      typeof tabId !== 'string' ||
      typeof wcId !== 'number' ||
      !Number.isInteger(wcId) ||
      wcId <= 0
    ) {
      return
    }

    const contents = webContents.fromId(wcId)

    if (!contents || contents.isDestroyed() || !ownsBrowserContents(contents)) {
      return
    }

    const tab = tabs.get(tabId)

    if (!tab || tab.window || tab.guest === contents) {
      return
    }

    tab.guest = contents
    wire(tab)
    contents.once('destroyed', () => {
      if (tab.guest === contents) {
        delete tab.guest
      }
    })

    if (tab.attaching) {
      const pending = tab.attaching

      delete tab.attaching
      clearTimeout(pending.timer)
      pending.resolve(contents)
    }

    pushState()
  })

  ipcMain.on(ipcChannels.browser.visible, (event, value: unknown) => {
    adoptHost(event.sender)
    if (panelVisible || value === true) {
      touchShownTab()
    }

    panelVisible = value === true
    pushState()
  })

  idleTimer = setInterval(() => sweepIdleTabs(), idleSweepMs)
  idleTimer.unref()
}

export const disposeBrowser = () => {
  if (idleTimer) {
    clearInterval(idleTimer)
    idleTimer = null
  }

  const open = [...tabs.values()]

  tabs.clear()
  activeBySession.clear()
  selected = null
  panelVisible = false

  for (const tab of open) {
    cancelAttach(tab, 'The browser is shutting down.')
    detachDebugger(liveContents(tab), 'during shutdown')
    tab.window?.destroy()
  }
}
