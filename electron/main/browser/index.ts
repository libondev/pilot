import type {
  BrowserBounds,
  BrowserPanelState,
  BrowserTabState,
} from '../../../shared/ipc/ipc-api.js'
import type {
  BrowserWindow as BrowserWindowType,
  WebContents,
  WebContentsView as WebContentsViewType,
} from 'electron'
import { app, BrowserWindow, ipcMain, session, WebContentsView } from 'electron'
import { existsSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { isRecord } from '../../../shared/core/guards.js'
import { ipcChannels } from '../../../shared/ipc/channels.js'
import { activeSessionOf } from '../chat-run.js'
import { logError } from '../log.js'
import {
  bodyTextScript,
  browserWorldId,
  deepFindScript,
  elementViewportBoxScript,
  filesOfScript,
  focusScript,
  inspectScript,
  markScript,
  rectScript,
  selectScript,
  snapshotScript,
  selectorStateScript,
  scrollToScript,
  textConditionScript,
  unmarkScript,
  watchScript,
} from './page-script.js'

// The app's own browser: Electron's Chromium over the DevTools protocol; a tab is a window scoped to
// the conversation that opened it.

// Long enough for a heavy page, short enough that a model is not left waiting.
const navigationTimeoutMs = 30_000
// How long a click or a submit may take to settle into a new page.
const settleTimeoutMs = 4_000
// A window a page opened sits over its opener, so it is popup-sized.
const popupViewport = { width: 1024, height: 760 }
// A page left alone this long gives its renderer back; the next use reloads it where it was.
const tabIdleMs = 10 * 60 * 1000
// Each page is a renderer of its own, so a conversation keeps four and loses the one used longest ago.
const maxTabsPerSession = 4
const sweepIntervalMs = 60 * 1000

type Inspect = {
  ok: boolean
  error?: string
  tag: string
  type: string
  select: boolean
  toggle: boolean
  file: boolean
  editable: boolean
  disabled: boolean
  readOnly: boolean
  label: string
}

type Rect = { ok: boolean; x?: number; y?: number; disabled?: boolean; error?: string }
type Outcome = { ok: boolean; error?: string; value?: string }

type Tab = {
  id: string
  // Never handed to another conversation.
  sessionId: string
  // The page in the panel, or the window a page opened for itself.
  view?: WebContentsViewType
  window?: BrowserWindowType
  // Tabs a page opened from this one.
  popups: string[]
  // The last navigation refused, said back to the model.
  refused: string
  // Kept while the page is asleep, when there is no contents to ask.
  url: string
  title: string
  // When a tool last worked in this tab; the sweep and the cap are about this.
  touchedAt: number
  pendingUrl?: string
  // Opt-in: Runtime.enable is observable from the page.
  console: Capture<ConsoleEntry>
  network: Capture<NetworkEntry> & {
    pending: Map<string, { entry: NetworkEntry; startedAt: number }>
  }
  // Files this tab saved, newest last.
  downloads: DownloadRecord[]
}

type DownloadRecord = {
  name: string
  path: string
  url: string
  state: string
  bytes: number
}

type ConsoleEntry = {
  seq: number
  at: string
  level: string
  text: string
}

type NetworkEntry = {
  seq: number
  at: string
  method: string
  url: string
  status?: number
  type?: string
  mime?: string
  bytes?: number
  ms?: number
  failed?: string
}

type Capture<T> = { entries: T[]; seq: number; enabled: boolean; dropped: number }

// Enough to debug a page, small enough that a chatty one cannot eat the app's memory.
const captureLimit = 300
const entryTextLimit = 2_000

const tabs = new Map<string, Tab>()
const activeBySession = new Map<string, string>()
// A page that is loading after waking: the first command waits for it, or it would run in about:blank.
const waking = new WeakMap<WebContents, Promise<unknown>>()
let counter = 0
let sweeper: ReturnType<typeof setInterval> | null = null

// Its own storage: a page here never sees Pilot's own, and sign-ins outlive a restart.
const partition = 'persist:pilot-browser'

// Tabs the user opened from the panel; no conversation owns them, so no agent may act on them.
const panelSession = 'panel'

// The app keeps its own windows on its own origin; this partition is the exception.
// Identity by session, because a page can open a window Electron creates itself.
export const ownsBrowserContents = (contents: WebContents) =>
  contents.session === session.fromPartition(partition)

const isHttpUrl = (value: string) => {
  try {
    const url = new URL(value)
    return url.protocol === 'http:' || url.protocol === 'https:'
  } catch {
    return false
  }
}

// A bare host becomes https; anything that is not a web page is refused.
const absoluteUrl = (value: string) => {
  const text = value.trim()

  if (!text) {
    throw new Error('navigate needs a URL.')
  }

  if (/^[a-z][a-z0-9+.-]*:/i.test(text)) {
    if (!isHttpUrl(text)) {
      throw new Error(
        `Only http and https pages open here, and "${text}" is not one. "file:", "javascript:" and browser-internal pages are refused.`,
      )
    }

    return text
  }

  return `https://${text}`
}

const contentsOf = (tab: Tab) => {
  const contents = tab.view ? tab.view.webContents : tab.window?.webContents

  if (!contents || contents.isDestroyed()) {
    throw new Error(`Tab ${tab.id} is gone. Use action "tabs" to see the open ones.`)
  }

  return contents
}

/** Absent for a page asleep: its tab is still open, its renderer is not. */
const liveContents = (tab: Tab) => {
  const contents = tab.view ? tab.view.webContents : tab.window?.webContents

  return contents && !contents.isDestroyed() ? contents : null
}

const remember = (tab: Tab) => {
  const contents = liveContents(tab)

  if (contents) {
    tab.url = contents.getURL()
    tab.title = contents.getTitle()
  }
}

const tabOf = (id: string, sessionId?: string) => {
  const tab = tabs.get(id)

  if (!tab || tab.window?.isDestroyed() || tab.view?.webContents.isDestroyed()) {
    throw new Error(`Tab ${id} is not open. Use action "tabs" to see the open ones.`)
  }

  if (sessionId && tab.sessionId !== sessionId) {
    throw new Error(`Tab ${id} belongs to another conversation.`)
  }

  return tab
}

const wakeTab = (tab: Tab) => {
  if (liveContents(tab)) {
    return
  }

  const view = new WebContentsView({ webPreferences: browserPreferences })

  tab.view = view
  wire(tab)
  waking.set(
    view.webContents,
    view.webContents.loadURL(tab.url || 'about:blank').catch(() => undefined),
  )
}

const awakened = (tab: Tab) => {
  tab.touchedAt = Date.now()
  wakeTab(tab)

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

const targetOf = (sessionId: string, id?: string) => awakened(pinpoint(sessionId, id))

// Asleep is still open: only a destroyed page or window is gone.
const usable = (tab: Tab) => !tab.window?.isDestroyed() && !tab.view?.webContents.isDestroyed()

const ensureTab = (sessionId: string, id: string) => {
  const existing = tabs.get(id)

  return existing && usable(existing)
    ? awakened(tabOf(id, sessionId))
    : createTab({ sessionId, id })
}

const ensureActiveTab = (sessionId: string) => {
  const active = activeBySession.get(sessionId)
  const tab = active ? tabs.get(active) : undefined

  return tab && usable(tab) ? awakened(tab) : createTab({ sessionId })
}

const attached = (contents: WebContents) => {
  if (contents.debugger.isAttached()) {
    return
  }

  try {
    contents.debugger.attach('1.3')
  } catch (error) {
    throw new Error(
      `The page could not be attached to: ${error instanceof Error ? error.message : String(error)}`,
    )
  }
}

const send = async <T>(contents: WebContents, method: string, params?: Record<string, unknown>) => {
  attached(contents)
  await waking.get(contents)

  return (await contents.debugger.sendCommand(method, params)) as T
}

const runInPage = async <T>(contents: WebContents, code: string) => {
  await waking.get(contents)

  return (await contents.executeJavaScriptInIsolatedWorld(browserWorldId, [{ code }])) as T
}

const settle = (contents: WebContents, ms: number) =>
  new Promise<void>((resolve) => {
    if (!contents.isLoading()) {
      setTimeout(resolve, 50)

      return
    }

    let timer: NodeJS.Timeout

    const done = () => {
      clearTimeout(timer)
      contents.off('did-stop-loading', done)
      resolve()
    }

    timer = setTimeout(done, ms)
    contents.on('did-stop-loading', done)
  })

/** Rejects when the run is stopped; the raced work is discarded, not cancelled. */
export const withStop = <T>(task: Promise<T>, signal?: AbortSignal): Promise<T> => {
  if (!signal) {
    return task
  }

  let fail: (() => void) | undefined

  const stop = new Promise<never>((_resolve, reject) => {
    fail = () => reject(new Error('The call was stopped before it finished.'))

    if (signal.aborted) {
      fail()

      return
    }

    signal.addEventListener('abort', fail, { once: true })
  })

  // The loser of the race still settles, and its rejection must not surface as unhandled
  void task.catch(() => undefined)
  void stop.catch(() => undefined)

  const raced = Promise.race([task, stop])

  // Neither listener nor promise outlives the call: a long conversation makes many of these
  void raced.then(
    () => fail && signal.removeEventListener('abort', fail),
    () => fail && signal.removeEventListener('abort', fail),
  )

  return raced
}

type Watch = { last: number; mutations: number; url: string }

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const timer = setTimeout(resolve, ms)

    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(timer)
        reject(new Error('The wait was stopped.'))
      },
      { once: true },
    )
  })

// The only signal that tells a route change apart from nothing having happened.
const quietUntil = async (
  contents: WebContents,
  options: { quietMs: number; minMs: number; maxMs: number },
) => {
  const started = Date.now()
  const deadline = started + options.maxMs

  while (true) {
    const state = await runInPage<Watch>(contents, watchScript)
    const now = Date.now()
    const quietFor = now - Math.max(state.last, started)

    if (now - started >= options.minMs && quietFor >= options.quietMs) {
      return { settled: true }
    }

    if (now >= deadline) {
      return { settled: false }
    }

    await sleep(120)
  }
}

// A load ends with an event; a route change ends when the page stops mutating.
const afterAction = async (contents: WebContents, beforeUrl: string) => {
  await sleep(60)

  if (contents.isLoading()) {
    await settle(contents, settleTimeoutMs)
  }

  const quiet = await quietUntil(contents, { quietMs: 250, minMs: 250, maxMs: 2_500 })
  const url = contents.getURL()

  return {
    url,
    navigated: url !== beforeUrl,
    ...(quiet.settled ? {} : { stillChanging: true }),
  }
}

// The same wait as a rejection: a navigation the model should hear about.
const loaded = async (contents: WebContents, url: string) => {
  let onFail: (
    event: unknown,
    code: number,
    description: string,
    validatedURL: string,
    isMainFrame: boolean,
  ) => void

  const failure = new Promise<never>((_resolve, reject) => {
    onFail = (_event, code, description, validatedURL, isMainFrame) => {
      // -3 is ERR_ABORTED: a redirect or a cancelled load, not a page that failed to arrive
      if (!isMainFrame || code === -3) {
        return
      }

      reject(new Error(`Could not load ${validatedURL || url}: ${description} (${code}).`))
    }

    contents.on('did-fail-load', onFail)
  })

  const timeout = new Promise<never>((_resolve, reject) => {
    setTimeout(
      () =>
        reject(new Error(`Loading ${url} timed out after ${navigationTimeoutMs / 1000} seconds.`)),
      navigationTimeoutMs,
    ).unref()
  })

  try {
    await Promise.race([settle(contents, navigationTimeoutMs), failure, timeout])
  } finally {
    contents.off('did-fail-load', onFail!)
  }
}

let sessionPrepared = false

const prepareSession = (contents: WebContents) => {
  const session = contents.session

  // A page gets no camera, no geolocation, no notifications: none of that was asked for by a person
  session.setPermissionCheckHandler(() => false)
  session.setPermissionRequestHandler((_webContents, _permission, callback) => callback(false))

  if (sessionPrepared) {
    return
  }

  sessionPrepared = true

  // Downloads go to the user's own folder; the tab that started one is told, so the model can name
  // the file it produced.
  session.on('will-download', (_event, item, initiator) => {
    const tab = initiator
      ? [...tabs.values()].find((entry) => {
          try {
            return contentsOf(entry) === initiator
          } catch {
            return false
          }
        })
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

// The page is not Pilot's interface: no preload, no Node, and devtools off because an open devtools
// cannot share a target with the debugger this tool drives.
const browserPreferences = {
  partition,
  sandbox: true,
  contextIsolation: true,
  nodeIntegration: false,
  devTools: false,
  // A hidden window still paints and still takes input, or nothing works until the user looks
  backgroundThrottling: false,
}

// The app window and the rectangle its panel gives the page; one page view is mounted at a time.
let appWindow: BrowserWindowType | null = null
let appWindowOf: (() => BrowserWindowType | null) | null = null
let host: BrowserWindowType | null = null
let bounds: BrowserBounds | null = null
let selected: string | null = null
let mounted: string | null = null

const sync = () => {
  if (mounted) {
    const previous = tabs.get(mounted)?.view

    if (previous && host) {
      try {
        host.contentView.removeChildView(previous)
      } catch (error) {
        logError('browser', 'failed to remove the page view', error)
      }
    }

    mounted = null
  }

  const tab = selected && bounds ? tabs.get(selected) : undefined

  if (!host || !tab?.view || !bounds) {
    return
  }

  host.contentView.addChildView(tab.view)
  tab.view.setBounds(bounds)
  mounted = tab.id
}

const panelState = (): BrowserPanelState => ({
  active: selected,
  canShare: Boolean(host && activeSessionOf(host.webContents.id)),
  tabs: [...tabs.values()]
    .filter((tab) => tab.view && !tab.view.webContents.isDestroyed())
    .map((tab) => stateOf(tab)),
})

const pushState = () => {
  if (host && !host.isDestroyed() && !host.webContents.isDestroyed()) {
    host.webContents.send(ipcChannels.browser.state, panelState())
  }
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
    selected = [...tabs.values()].find((entry) => entry.view)?.id ?? null
    sync()
    pushState()
  }
}

/**
 * What a page needs once, whether it is adopted or woken again: the capture, the guards and the
 * DevTools session. A new page starts with none of them.
 */
const wire = (tab: Tab) => {
  // Every captured event lands here; a page that breaks one must not break the tab
  contentsOf(tab).debugger.on('message', (_event, method, params) => {
    try {
      collect(tab, method, params as Record<string, unknown>)
    } catch (error) {
      logError('browser', `failed to record ${method}`, error)
    }
  })

  guardContents(tab)
  attached(contentsOf(tab))

  // A page that woke again starts with the domains the one before it had enabled still off.
  if (tab.console.enabled) {
    void send(contentsOf(tab), 'Runtime.enable').catch(() => undefined)
  }

  if (tab.network.enabled) {
    void send(contentsOf(tab), 'Network.enable').catch(() => undefined)
  }
}

const adopt = (
  sessionId: string,
  options: { id?: string; active: boolean; view?: WebContentsViewType; window?: BrowserWindowType },
) => {
  const id = options.id?.trim() || `t${++counter}`
  const tab: Tab = {
    id,
    sessionId,
    ...(options.view ? { view: options.view } : {}),
    ...(options.window ? { window: options.window } : {}),
    popups: [],
    refused: '',
    url: '',
    title: '',
    touchedAt: Date.now(),
    console: { entries: [], seq: 0, enabled: false, dropped: 0 },
    network: { entries: [], seq: 0, enabled: false, dropped: 0, pending: new Map() },
    downloads: [],
  }

  tabs.set(id, tab)

  wire(tab)

  if (options.active) {
    activeBySession.set(sessionId, id)
  }

  options.window?.setMenuBarVisibility(false)

  const window = options.window

  window?.on('closed', () => {
    if (tabs.get(id) === tab) {
      tabs.delete(id)
    }

    forgetTab(tab)
  })

  return tab
}

// A window a page opens stays a window: Electron builds it, so the opener relationship survives and
// a sign-in popup can still answer the page that opened it.
const guardContents = (tab: Tab) => {
  const contents = contentsOf(tab)

  contents.setWindowOpenHandler((details) => {
    if (!isHttpUrl(details.url)) {
      tab.refused = details.url

      return { action: 'deny' }
    }

    return {
      action: 'allow',
      overrideBrowserWindowOptions: {
        width: popupViewport.width,
        height: popupViewport.height,
        minWidth: 420,
        minHeight: 480,
        // A page opens a window because a person has something to do in it
        show: true,
        title: 'Pilot browser',
        backgroundColor: '#ffffff',
        webPreferences: browserPreferences,
      },
    }
  })

  contents.on('did-create-window', (window) => {
    const opened = adopt(tab.sessionId, { active: false, window })

    tab.popups.push(opened.id)
  })

  contents.on('will-navigate', (event, url) => {
    if (isHttpUrl(url)) {
      return
    }

    event.preventDefault()
    tab.refused = url
  })

  contents.on('will-attach-webview', (event) => event.preventDefault())
  contents.on('page-title-updated', (_event, title) => {
    remember(tab)

    if (tab.window && !tab.window.isDestroyed()) {
      tab.window.setTitle(`${title || 'Pilot browser'} — ${tab.id}`)
    }

    pushState()
  })

  contents.on('did-start-loading', pushState)
  contents.on('did-stop-loading', () => {
    remember(tab)
    tab.pendingUrl = undefined
    pushState()
  })
  contents.on('did-navigate', () => {
    remember(tab)
    tab.pendingUrl = undefined
    pushState()
  })
  contents.on('did-navigate-in-page', () => {
    remember(tab)
    tab.pendingUrl = undefined
    pushState()
  })
  contents.on('did-fail-load', () => {
    tab.pendingUrl = undefined
    pushState()
  })

  prepareSession(contents)
}

const createTab = (options: { sessionId: string; id?: string; show?: boolean }) => {
  const wanted = options.id?.trim()

  if (wanted && tabs.has(wanted)) {
    throw new Error(
      `Tab ${wanted} is already open. Pick another id, or use action "tabs" to see it.`,
    )
  }

  const view = new WebContentsView({ webPreferences: browserPreferences })
  const tab = adopt(options.sessionId, { id: wanted, active: true, view })

  if (options.show) {
    showTab(options.sessionId, tab.id)
  }

  enforceLimit(options.sessionId)

  return tab
}

const tabState = (tab: Tab) => {
  const contents = liveContents(tab)

  return {
    tab: tab.id,
    url: contents?.getURL() || tab.url,
    title: contents?.getTitle() || tab.title,
    visible: tab.view ? mounted === tab.id : Boolean(tab.window?.isVisible()),
  }
}

const stateOf = (tab: Tab): BrowserTabState => {
  const contents = contentsOf(tab)

  return {
    tab: tab.id,
    // The address bar shows the destination as soon as it is known, not when the page arrives
    url: tab.pendingUrl ?? contents.getURL(),
    title: contents.getTitle(),
    loading: contents.isLoading(),
    canGoBack: contents.navigationHistory.canGoBack(),
    canGoForward: contents.navigationHistory.canGoForward(),
    shared: tab.sessionId !== panelSession,
  }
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

const pushCapture = <T>(capture: Capture<T>, entry: T) => {
  capture.entries.push(entry)

  if (capture.entries.length > captureLimit) {
    const overflow = capture.entries.length - captureLimit

    capture.entries.splice(0, overflow)
    capture.dropped += overflow
  }
}

/** CDP hands values back as unknown; only a string or a number is worth printing. */
const asText = (value: unknown, fallback = '') => {
  if (typeof value === 'string') {
    return value
  }

  if (typeof value === 'number') {
    return String(value)
  }

  return fallback
}

const remoteText = (arg: unknown): string => {
  if (!isRecord(arg)) {
    return ''
  }

  if (typeof arg.value === 'string') {
    return arg.value
  }

  if (arg.value !== undefined) {
    try {
      return JSON.stringify(arg.value)
    } catch {
      return asText(arg.value)
    }
  }

  const preview = isRecord(arg.preview) ? arg.preview : null

  if (preview && Array.isArray(preview.properties)) {
    const properties = preview.properties
      .filter(isRecord)
      .map((property) => `${asText(property.name)}: ${asText(property.value)}`)

    return `${asText(preview.description, 'object')}{${properties.join(', ')}}`
  }

  return typeof arg.description === 'string' ? arg.description : asText(arg.type)
}

const consoleText = (args: unknown) => {
  if (!Array.isArray(args)) {
    return ''
  }

  return args.map(remoteText).join(' ').slice(0, entryTextLimit)
}

const secretParam = /token|key|secret|password|passwd|code|signature|sig|session|auth|credential/i

const redactUrl = (value: string) => {
  try {
    const url = new URL(value)

    url.username = ''
    url.password = ''

    for (const key of url.searchParams.keys()) {
      if (secretParam.test(key)) {
        url.searchParams.set(key, 'REDACTED')
      }
    }

    return url.toString()
  } catch {
    return value
  }
}

// Both captures arrive here; each one decides whether it is recording.
const collect = (tab: Tab, method: string, params: Record<string, unknown>) => {
  if (method === 'Runtime.consoleAPICalled') {
    if (!tab.console.enabled) {
      return
    }

    tab.console.seq += 1
    pushCapture(tab.console, {
      seq: tab.console.seq,
      at: new Date().toISOString(),
      level: asText(params.type, 'log'),
      text: consoleText(params.args),
    })

    return
  }

  if (method === 'Runtime.exceptionThrown') {
    if (!tab.console.enabled) {
      return
    }

    const details = isRecord(params.exceptionDetails) ? params.exceptionDetails : {}
    const exception = isRecord(details.exception) ? details.exception : {}

    tab.console.seq += 1
    pushCapture(tab.console, {
      seq: tab.console.seq,
      at: new Date().toISOString(),
      level: 'error',
      text: (asText(exception.description) || asText(details.text) || 'Uncaught exception').slice(
        0,
        entryTextLimit,
      ),
    })

    return
  }

  if (!tab.network.enabled) {
    return
  }

  const requestId = asText(params.requestId)

  if (method === 'Network.requestWillBeSent') {
    const request = isRecord(params.request) ? params.request : {}

    tab.network.seq += 1

    const entry: NetworkEntry = {
      seq: tab.network.seq,
      at: new Date().toISOString(),
      method: asText(request.method, 'GET'),
      url: redactUrl(asText(request.url)),
      ...(typeof params.type === 'string' ? { type: params.type } : {}),
    }

    pushCapture(tab.network, entry)
    tab.network.pending.set(requestId, { entry, startedAt: Date.now() })

    return
  }

  const pending = tab.network.pending.get(requestId)

  if (!pending) {
    return
  }

  if (method === 'Network.responseReceived') {
    const response = isRecord(params.response) ? params.response : {}

    if (typeof response.status === 'number') {
      pending.entry.status = response.status
    }

    if (typeof response.mimeType === 'string') {
      pending.entry.mime = response.mimeType
    }

    return
  }

  if (method === 'Network.loadingFinished') {
    pending.entry.ms = Date.now() - pending.startedAt

    if (typeof params.encodedDataLength === 'number') {
      pending.entry.bytes = params.encodedDataLength
    }

    tab.network.pending.delete(requestId)

    return
  }

  if (method === 'Network.loadingFailed') {
    pending.entry.failed = asText(params.errorText, 'failed')
    pending.entry.ms = Date.now() - pending.startedAt
    tab.network.pending.delete(requestId)
  }
}

type CaptureRead = {
  sessionId: string
  tab?: string
  since?: number
  limit?: number
  filter?: string
  clear?: boolean
}

const matchedConsole = (tab: Tab, input: CaptureRead & { errorsOnly?: boolean }) => {
  const errorsOnly = input.errorsOnly === true
  const filter = input.filter?.toLowerCase() ?? ''
  const since = input.since ?? 0

  return tab.console.entries.filter((entry) => {
    if (entry.seq <= since) {
      return false
    }

    if (errorsOnly && entry.level !== 'error' && entry.level !== 'assert') {
      return false
    }

    return !filter || entry.text.toLowerCase().includes(filter)
  })
}

const limited = <T>(entries: readonly T[], limit?: number) => {
  const size = Math.max(1, Math.min(limit ?? 200, captureLimit))

  return { entries: entries.slice(-size), cut: Math.max(0, entries.length - size) }
}

export const startConsole = async (input: { sessionId: string; tab?: string }) => {
  const tab = targetOf(input.sessionId, input.tab)
  const contents = contentsOf(tab)

  tab.console = { entries: [], seq: 0, enabled: true, dropped: 0 }
  await send(contents, 'Runtime.enable')

  return { tab: tab.id, capturing: 'console', entries: 0 }
}

export const readConsole = (input: CaptureRead & { errorsOnly?: boolean }) => {
  const tab = targetOf(input.sessionId, input.tab)
  const matched = matchedConsole(tab, input)
  const { entries, cut } = limited(matched, input.limit)

  if (input.clear === true) {
    tab.console.entries = []
  }

  return {
    tab: tab.id,
    capturing: tab.console.enabled,
    seq: tab.console.seq,
    dropped: tab.console.dropped,
    count: entries.length,
    ...(cut > 0 ? { truncated: cut } : {}),
    entries,
  }
}

export const stopConsole = async (input: { sessionId: string; tab?: string }) => {
  const tab = targetOf(input.sessionId, input.tab)
  const contents = contentsOf(tab)

  tab.console.enabled = false
  await send(contents, 'Runtime.disable').catch(() => undefined)

  return { tab: tab.id, capturing: 'console', entries: tab.console.entries.length }
}

export const startNetwork = async (input: { sessionId: string; tab?: string }) => {
  const tab = targetOf(input.sessionId, input.tab)
  const contents = contentsOf(tab)

  tab.network = { entries: [], seq: 0, enabled: true, dropped: 0, pending: new Map() }
  await send(contents, 'Network.enable')

  return { tab: tab.id, capturing: 'network', entries: 0 }
}

export const readNetwork = (input: CaptureRead) => {
  const tab = targetOf(input.sessionId, input.tab)
  const since = input.since ?? 0
  const filter = input.filter?.toLowerCase() ?? ''
  const matched = tab.network.entries.filter(
    (entry) => entry.seq > since && (!filter || entry.url.toLowerCase().includes(filter)),
  )
  const { entries, cut } = limited(matched, input.limit)

  if (input.clear === true) {
    tab.network.entries = []
  }

  return {
    tab: tab.id,
    capturing: tab.network.enabled,
    seq: tab.network.seq,
    dropped: tab.network.dropped,
    count: entries.length,
    ...(cut > 0 ? { truncated: cut } : {}),
    entries,
  }
}

export const stopNetwork = async (input: { sessionId: string; tab?: string }) => {
  const tab = targetOf(input.sessionId, input.tab)
  const contents = contentsOf(tab)

  tab.network.enabled = false
  tab.network.pending.clear()
  await send(contents, 'Network.disable').catch(() => undefined)

  return { tab: tab.id, capturing: 'network', entries: tab.network.entries.length }
}

export const showTab = (sessionId: string, id?: string) => {
  const tab = targetOf(sessionId, id)

  if (!tab.view) {
    tab.window?.show()
    tab.window?.focus()

    return tabState(tab)
  }

  selected = tab.id

  const target = host ?? appWindowOf?.() ?? appWindow

  if (target && !target.isDestroyed()) {
    host = target
    target.webContents.send(ipcChannels.browser.reveal, tab.id)
  }

  sync()
  pushState()

  return tabState(tab)
}

export const hideTab = (sessionId: string, id?: string) => {
  const tab = targetOf(sessionId, id)

  if (!tab.view) {
    tab.window?.hide()

    return tabState(tab)
  }

  const target = host ?? appWindowOf?.() ?? appWindow

  if (target && !target.isDestroyed()) {
    target.webContents.send(ipcChannels.browser.conceal)
  }

  // The panel is about to unmount, so the page leaves the window now rather than on its next report
  bounds = null
  sync()
  pushState()

  return tabState(tab)
}

const destroyTab = (tab: Tab) => {
  if (tab.view) {
    if (mounted === tab.id && host) {
      try {
        host.contentView.removeChildView(tab.view)
      } catch (error) {
        logError('browser', 'failed to remove the page view', error)
      }

      mounted = null
    }

    tabs.delete(tab.id)
    tab.view.webContents.close()

    return
  }

  tabs.delete(tab.id)
  tab.window?.destroy()
}

/**
 * A page nobody is looking at gives its renderer back: the tab keeps its identity, its URL and its
 * title, and the next tool that works in it loads the page again.
 */
const sleepTab = (tab: Tab) => {
  if (!tab.view || mounted === tab.id) {
    return false
  }

  remember(tab)
  tab.view.webContents.close()
  delete tab.view

  return true
}

const sweepTabs = () => {
  const now = Date.now()
  let slept = false

  for (const tab of tabs.values()) {
    if (now - tab.touchedAt >= tabIdleMs) {
      slept = sleepTab(tab) || slept
    }
  }

  if (slept) {
    pushState()
  }
}

// The one used longest ago goes: a conversation that opens a fifth page loses the fourth.
const enforceLimit = (sessionId: string) => {
  const mine = [...tabs.values()].filter((tab) => tab.sessionId === sessionId && tab.view)

  for (const tab of mine
    .filter((entry) => mounted !== entry.id && selected !== entry.id)
    .sort((a, b) => a.touchedAt - b.touchedAt)
    .slice(0, Math.max(0, mine.length - maxTabsPerSession))) {
    destroyTab(tab)
    forgetTab(tab)
  }
}

export const closeTab = (sessionId: string, id?: string) => {
  const tab = pinpoint(sessionId, id)

  destroyTab(tab)
  forgetTab(tab)

  return openTabs(sessionId)
}

/** A conversation that is gone takes its pages with it: nothing could reach them again. */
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

export const newTab = (input: { sessionId: string; id?: string; url?: string; show?: boolean }) => {
  const tab = input.id
    ? ensureTab(input.sessionId, input.id)
    : createTab({ sessionId: input.sessionId, show: input.show })

  if (input.url) {
    const contents = contentsOf(tab)
    const url = absoluteUrl(input.url)

    void contents.loadURL(url).catch(() => undefined)

    return loaded(contents, url).then(() => tabState(tab))
  }

  return tabState(tab)
}

export const selectTab = (sessionId: string, id: string) => {
  const tab = awakened(tabOf(id, sessionId))

  activeBySession.set(sessionId, id)

  if (tab.view) {
    selected = id
    sync()
    pushState()
  }

  return openTabs(sessionId)
}

/** The panel's IPC: every call is about the tab the panel is showing. */
export const registerBrowser = (options: { host: () => BrowserWindowType | null }) => {
  appWindowOf = options.host
  appWindow = options.host()

  sweeper ??= setInterval(sweepTabs, sweepIntervalMs)
  sweeper.unref()

  const shown = () => (selected ? tabs.get(selected) : undefined)

  const adoptHost = (sender: WebContents) => {
    const window = BrowserWindow.fromWebContents(sender) ?? appWindow

    if (window && !window.isDestroyed()) {
      host = window
    }
  }

  ipcMain.handle(ipcChannels.browser.current, (event) => {
    adoptHost(event.sender)

    // Opening the panel by hand shows whichever page is already there
    if (!selected) {
      selected = [...tabs.values()].find((tab) => tab.view)?.id ?? null
      sync()
    }

    return panelState()
  })

  // The page the panel is showing if it belongs to no conversation, else the newest page of the
  // user's own, else a new one. A page a conversation is on is never replaced.
  const ownTab = () => {
    const current = shown()

    if (current && current.sessionId === panelSession) {
      return current
    }

    const mine = [...tabs.values()].filter(
      (tab) => tab.sessionId === panelSession && tab.view && !tab.view.webContents.isDestroyed(),
    )

    return mine[mine.length - 1] ?? createTab({ sessionId: panelSession })
  }

  ipcMain.handle(ipcChannels.browser.go, async (event, value: unknown, options: unknown) => {
    adoptHost(event.sender)

    if (typeof value !== 'string' || !value.trim()) {
      return panelState()
    }

    try {
      // The address bar navigates the page it shows; a link from the chat asks for a page of the
      // user's own, so the conversation keeps the page it was reading
      const tab =
        isRecord(options) && options.own === true
          ? ownTab()
          : (shown() ?? createTab({ sessionId: panelSession }))

      // Nothing is open, so the address bar opens a page of the user's own: no conversation owns
      // it, which keeps the agent out of it
      if (tab.id !== selected) {
        selected = tab.id
        sync()
      }

      startNavigation(tab, value)
    } catch (error) {
      logError('browser', 'the panel could not open an address', error)
    }

    pushState()

    return panelState()
  })

  ipcMain.handle(ipcChannels.browser.back, async (event) => {
    adoptHost(event.sender)

    const tab = shown()

    if (tab) {
      await goBack(tab.sessionId, tab.id).catch(() => undefined)
    }

    return panelState()
  })

  ipcMain.handle(ipcChannels.browser.forward, async (event) => {
    adoptHost(event.sender)

    const tab = shown()

    if (tab) {
      await goForward(tab.sessionId, tab.id).catch(() => undefined)
    }

    return panelState()
  })

  ipcMain.handle(ipcChannels.browser.reload, (event) => {
    adoptHost(event.sender)

    const tab = shown()

    if (tab) {
      contentsOf(tab).reload()
    }

    return panelState()
  })

  ipcMain.handle(ipcChannels.browser.stop, (event) => {
    adoptHost(event.sender)

    const tab = shown()

    if (tab) {
      contentsOf(tab).stop()
    }
  })

  ipcMain.handle(ipcChannels.browser.select, (event, value: unknown) => {
    adoptHost(event.sender)

    if (typeof value === 'string' && tabs.get(value)?.view) {
      selected = value
      sync()
    }

    pushState()

    return panelState()
  })

  ipcMain.handle(ipcChannels.browser.close, (event, value: unknown) => {
    adoptHost(event.sender)

    const tab = typeof value === 'string' ? tabs.get(value) : undefined

    if (tab?.view) {
      closeTab(tab.sessionId, tab.id)
    }

    return panelState()
  })

  ipcMain.handle(ipcChannels.browser.share, (event, value: unknown) => {
    adoptHost(event.sender)

    const tab = typeof value === 'string' ? tabs.get(value) : undefined
    const window = BrowserWindow.fromWebContents(event.sender)

    if (tab?.view && window) {
      // Sharing means "this page is the conversation's business now"; taking it back returns it to
      // the panel, where no agent can reach it
      tab.sessionId =
        tab.sessionId === panelSession
          ? (activeSessionOf(window.webContents.id) ?? panelSession)
          : panelSession

      if (tab.sessionId !== panelSession && !activeBySession.has(tab.sessionId)) {
        activeBySession.set(tab.sessionId, tab.id)
      }
    }

    pushState()

    return panelState()
  })

  // The panel reports the rectangle it leaves for the page, and null when it is not on screen
  ipcMain.on(ipcChannels.browser.bounds, (event, value: unknown) => {
    adoptHost(event.sender)

    bounds =
      isRecord(value) &&
      typeof value.x === 'number' &&
      typeof value.y === 'number' &&
      typeof value.width === 'number' &&
      typeof value.height === 'number' &&
      value.width > 0 &&
      value.height > 0
        ? { x: value.x, y: value.y, width: value.width, height: value.height }
        : null

    // The panel is showing again: a page that went to sleep while it was closed comes back here.
    const tab = selected ? tabs.get(selected) : undefined

    if (bounds && tab) {
      wakeTab(tab)
    }

    sync()
    pushState()
  })
}

export const disposeBrowser = () => {
  const open = [...tabs.values()]

  if (sweeper) {
    clearInterval(sweeper)
    sweeper = null
  }

  tabs.clear()
  activeBySession.clear()
  selected = null
  mounted = null
  bounds = null

  for (const tab of open) {
    try {
      const contents = liveContents(tab)

      if (contents?.debugger.isAttached()) {
        contents.debugger.detach()
      }

      contents?.close()
    } catch (error) {
      logError('browser', 'failed to close a page', error)
    }

    tab.window?.destroy()
  }
}

const startNavigation = (tab: Tab, value: string) => {
  const url = absoluteUrl(value)
  const contents = contentsOf(tab)

  tab.popups = []
  tab.refused = ''
  tab.pendingUrl = url
  void contents.loadURL(url).catch(() => undefined)
  pushState()
}

export const navigate = async (input: {
  sessionId: string
  url: string
  tab?: string
  signal?: AbortSignal
}) => {
  const url = absoluteUrl(input.url)
  const tab = input.tab ? ensureTab(input.sessionId, input.tab) : ensureActiveTab(input.sessionId)
  const contents = contentsOf(tab)

  tab.popups = []
  tab.refused = ''
  tab.pendingUrl = url
  void contents.loadURL(url).catch(() => undefined)

  // A stopped run should not leave a page loading: the user asked for the call to end
  const stopLoad = () => {
    try {
      contents.stop()
    } catch {
      // The window went away with the load; there is nothing left to stop
    }
  }

  input.signal?.addEventListener('abort', stopLoad, { once: true })

  try {
    await withStop(loaded(contents, url), input.signal)
  } finally {
    input.signal?.removeEventListener('abort', stopLoad)
  }

  // A page that loads its content from script keeps mutating after the load event
  await quietUntil(contents, { quietMs: 200, minMs: 100, maxMs: 1_500 })

  return {
    ...tabState(tab),
    ...(tab.refused ? { refused: tab.refused } : {}),
    ...(tab.popups.length > 0 ? { opened: [...tab.popups] } : {}),
  }
}

export const snapshot = async (input: {
  sessionId: string
  tab?: string
  limit: number
  fullText: boolean
}) => {
  const tab = targetOf(input.sessionId, input.tab)
  const contents = contentsOf(tab)
  const result = await runInPage<{
    url: string
    title: string
    count: number
    lines: string[]
    headings: string[]
  }>(contents, snapshotScript(input.limit))

  const sections = [
    `Tab: ${tab.id}`,
    `URL: ${result.url}`,
    `Title: ${result.title || '(no title)'}`,
  ]

  if (result.headings.length > 0) {
    sections.push('', 'Headings:', ...result.headings.map((line) => `  ${line}`))
  }

  sections.push(
    '',
    result.count === 0
      ? 'No interactive elements on this page.'
      : `Interactive elements (${result.count}):`,
    ...result.lines.map((line) => `  ${line}`),
  )

  if (tab.popups.length > 0) {
    const opened = tab.popups
      .map((id) => {
        const child = tabs.get(id)
        return child && !child.window?.isDestroyed() ? `${id} (${contentsOf(child).getURL()})` : id
      })
      .join(', ')

    sections.push('', `This page opened: ${opened}. Switch with action "tabs", tabAction "select".`)
  }

  if (tab.refused) {
    sections.push(
      '',
      `A navigation to ${tab.refused} was refused: only http and https pages open here.`,
    )
  }

  if (tab.downloads.length > 0) {
    sections.push(
      '',
      'Downloads:',
      ...tab.downloads.map(
        (entry) => `  ${entry.name} → ${entry.path} (${entry.state}, ${entry.bytes} bytes)`,
      ),
    )
  }

  if (input.fullText) {
    const text = await runInPage<{ text: string; length: number }>(contents, bodyTextScript(20_000))

    sections.push(
      '',
      text.length > text.text.length
        ? `Page text (first ${text.text.length} of ${text.length} characters):`
        : 'Page text:',
      text.text,
    )
  }

  sections.push('', 'Refs belong to this snapshot; take another one after the page changes.')

  return { text: sections.join('\n'), elements: result.count, tab: tab.id }
}

const positionOf = async (contents: WebContents, ref: string) => {
  const rect = await runInPage<Rect>(contents, rectScript(ref))

  if (!rect.ok || typeof rect.x !== 'number' || typeof rect.y !== 'number') {
    throw new Error(rect.error ?? `Ref ${ref} could not be located.`)
  }

  return { x: rect.x, y: rect.y, disabled: rect.disabled === true }
}

/** CDP's `buttons` bitmask for the pressed mouse button. */
const buttonFlags = { left: 1, right: 2, middle: 4 } as const

const dispatchClick = async (
  contents: WebContents,
  x: number,
  y: number,
  options: { button: 'left' | 'right' | 'middle'; count: number },
) => {
  const button = options.button
  const buttons = buttonFlags[button]

  await send(contents, 'Input.dispatchMouseEvent', {
    type: 'mouseMoved',
    x,
    y,
    button: 'none',
    buttons: 0,
  })
  await send(contents, 'Input.dispatchMouseEvent', {
    type: 'mousePressed',
    x,
    y,
    button,
    buttons,
    clickCount: options.count,
  })
  await send(contents, 'Input.dispatchMouseEvent', {
    type: 'mouseReleased',
    x,
    y,
    button,
    buttons: 0,
    clickCount: options.count,
  })
}

const inspectOf = async (contents: WebContents, ref: string) =>
  runInPage<Inspect>(contents, inspectScript(ref))

export const click = async (input: {
  sessionId: string
  tab?: string
  ref: string
  button: 'left' | 'right' | 'middle'
  count: number
}) => {
  const tab = targetOf(input.sessionId, input.tab)
  const contents = contentsOf(tab)
  const info = await inspectOf(contents, input.ref)

  if (!info.ok) {
    throw new Error(info.error ?? `Ref ${input.ref} could not be inspected.`)
  }

  if (info.disabled) {
    throw new Error(`Ref ${input.ref} is disabled.`)
  }

  // A real click on a file input opens the system dialog and would leave the run waiting
  // for a person who was never asked; the file is attached with action "upload" instead.
  if (info.file) {
    throw new Error(
      `Ref ${input.ref} is a file input. A person picks the file: use action "upload" with a path from the workspace.`,
    )
  }

  const { x, y } = await positionOf(contents, input.ref)
  const before = contents.getURL()

  await dispatchClick(contents, x, y, { button: input.button, count: input.count })

  return { tab: tab.id, ...(await afterAction(contents, before)) }
}

// What fill means is decided by the element, not by what the model said.
export const fill = async (input: {
  sessionId: string
  tab?: string
  ref: string
  value: string
}) => {
  const tab = targetOf(input.sessionId, input.tab)
  const contents = contentsOf(tab)
  const info = await inspectOf(contents, input.ref)

  if (!info.ok) {
    throw new Error(info.error ?? `Ref ${input.ref} could not be inspected.`)
  }

  if (info.disabled) {
    throw new Error(`Ref ${input.ref} is disabled.`)
  }

  if (info.file) {
    throw new Error(
      `Ref ${input.ref} is a file input. A person picks the file: use action "upload" with a path from the workspace.`,
    )
  }

  if (info.toggle) {
    const { x, y } = await positionOf(contents, input.ref)
    const before = contents.getURL()

    await dispatchClick(contents, x, y, { button: 'left', count: 1 })

    return { tab: tab.id, kind: 'toggle' as const, ...(await afterAction(contents, before)) }
  }

  if (info.select) {
    const picked = await runInPage<Outcome>(contents, selectScript(input.ref, input.value))

    if (!picked.ok) {
      throw new Error(picked.error ?? `Ref ${input.ref} could not be filled.`)
    }

    const before = contents.getURL()

    return {
      tab: tab.id,
      kind: 'select' as const,
      value: picked.value ?? '',
      ...(await afterAction(contents, before)),
    }
  }

  if (!info.editable) {
    throw new Error(
      `Ref ${input.ref} is a ${info.type || info.tag}, not a field: use "click" for it instead of "fill".`,
    )
  }

  if (info.readOnly) {
    throw new Error(`Ref ${input.ref} is read-only.`)
  }

  const focused = await runInPage<{ ok: boolean }>(contents, focusScript(input.ref, true))

  if (!focused.ok) {
    throw new Error(
      `Ref ${input.ref} could not take the focus: take a snapshot again before acting.`,
    )
  }

  await send(contents, 'Input.insertText', { text: input.value })

  return { tab: tab.id, kind: 'text' as const, value: input.value }
}
export const upload = async (input: {
  sessionId: string
  tab?: string
  ref: string
  path: string
}) => {
  const tab = targetOf(input.sessionId, input.tab)
  const contents = contentsOf(tab)
  const info = await inspectOf(contents, input.ref)

  if (!info.ok) {
    throw new Error(info.error ?? `Ref ${input.ref} could not be inspected.`)
  }

  if (!info.file) {
    throw new Error(`Ref ${input.ref} is a ${info.type || info.tag}, not a file input.`)
  }

  if (!existsSync(input.path) || !statSync(input.path).isFile()) {
    throw new Error(`There is no file at ${input.path}.`)
  }

  // The ref lives in an isolated world; the file API wants a node from the page's own,
  // so the element is marked, found again from the main world, and unmarked.
  const token = `pilot-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
  const marked = await runInPage<{ ok: boolean; error?: string }>(
    contents,
    markScript(input.ref, token),
  )

  if (!marked.ok) {
    throw new Error(marked.error ?? `Ref ${input.ref} could not be reached.`)
  }

  try {
    const handle = await send<{ result: { objectId?: string } }>(contents, 'Runtime.evaluate', {
      expression: deepFindScript(token),
      objectGroup: 'pilot-upload',
      returnByValue: false,
    })
    const objectId = handle.result?.objectId

    if (!objectId) {
      throw new Error(`Ref ${input.ref} is not on this page any more: take a snapshot again.`)
    }

    await send(contents, 'DOM.setFileInputFiles', { files: [input.path], objectId })
  } finally {
    await runInPage<boolean>(contents, unmarkScript(token)).catch(() => undefined)
    await send(contents, 'Runtime.releaseObjectGroup', { objectGroup: 'pilot-upload' }).catch(
      () => undefined,
    )
  }

  const files = await runInPage<{ count: number; names: string[] }>(
    contents,
    filesOfScript(input.ref),
  )

  return { tab: tab.id, files: files.count, names: files.names }
}

// Types into whatever holds the focus.
export const typeText = async (input: { sessionId: string; tab?: string; value: string }) => {
  const tab = targetOf(input.sessionId, input.tab)
  const contents = contentsOf(tab)

  await send(contents, 'Input.insertText', { text: input.value })

  return { tab: tab.id, typed: input.value }
}

type KeySpec = { key: string; code: string; keyCode: number; text?: string }

const namedKeys: Record<string, KeySpec> = {
  enter: { key: 'Enter', code: 'Enter', keyCode: 13, text: '\r' },
  return: { key: 'Enter', code: 'Enter', keyCode: 13, text: '\r' },
  tab: { key: 'Tab', code: 'Tab', keyCode: 9 },
  escape: { key: 'Escape', code: 'Escape', keyCode: 27 },
  esc: { key: 'Escape', code: 'Escape', keyCode: 27 },
  backspace: { key: 'Backspace', code: 'Backspace', keyCode: 8 },
  delete: { key: 'Delete', code: 'Delete', keyCode: 46 },
  arrowup: { key: 'ArrowUp', code: 'ArrowUp', keyCode: 38 },
  arrowdown: { key: 'ArrowDown', code: 'ArrowDown', keyCode: 40 },
  arrowleft: { key: 'ArrowLeft', code: 'ArrowLeft', keyCode: 37 },
  arrowright: { key: 'ArrowRight', code: 'ArrowRight', keyCode: 39 },
  home: { key: 'Home', code: 'Home', keyCode: 36 },
  end: { key: 'End', code: 'End', keyCode: 35 },
  pageup: { key: 'PageUp', code: 'PageUp', keyCode: 33 },
  pagedown: { key: 'PageDown', code: 'PageDown', keyCode: 34 },
  space: { key: ' ', code: 'Space', keyCode: 32, text: ' ' },
}

const modifierBits = (names: readonly string[]) =>
  names.reduce((bits, name) => {
    switch (name.toLowerCase()) {
      case 'alt':
        return bits | 1
      case 'control':
      case 'ctrl':
        return bits | 2
      case 'meta':
      case 'cmd':
      case 'command':
        return bits | 4
      case 'shift':
        return bits | 8
      default:
        return bits
    }
  }, 0)

const parseKey = (value: string) => {
  const parts = value.split('+').map((part) => part.trim())
  const last = parts.pop() ?? ''
  const modifiers = modifierBits(parts)
  const named = namedKeys[last.toLowerCase()]

  if (named) {
    return { ...named, modifiers }
  }

  if (!last) {
    throw new Error('press needs a key: "Enter", "Tab", "ArrowDown", "Control+A".')
  }

  const upper = last.toUpperCase()

  return {
    key: last,
    code: last.length === 1 ? `Key${upper}` : last,
    keyCode: upper.charCodeAt(0),
    // A shortcut types nothing; a bare character does
    ...(modifiers === 0 && last.length === 1 ? { text: last } : {}),
    modifiers,
  }
}

export const press = async (input: { sessionId: string; tab?: string; key: string }) => {
  const tab = targetOf(input.sessionId, input.tab)
  const contents = contentsOf(tab)
  const spec = parseKey(input.key)
  const before = contents.getURL()
  const base = {
    modifiers: spec.modifiers,
    key: spec.key,
    code: spec.code,
    windowsVirtualKeyCode: spec.keyCode,
    nativeVirtualKeyCode: spec.keyCode,
  }

  await send(contents, 'Input.dispatchKeyEvent', {
    type: 'keyDown',
    ...base,
    ...(spec.text ? { text: spec.text } : {}),
  })
  await send(contents, 'Input.dispatchKeyEvent', { type: 'keyUp', ...base })

  return { tab: tab.id, pressed: input.key, ...(await afterAction(contents, before)) }
}

export const scroll = async (input: {
  sessionId: string
  tab?: string
  deltaY: number
  deltaX: number
  ref?: string
  to?: 'top' | 'bottom'
}) => {
  const tab = targetOf(input.sessionId, input.tab)
  const contents = contentsOf(tab)

  if (input.to) {
    const moved = await runInPage<{ top: number; height: number }>(
      contents,
      scrollToScript(input.to),
    )

    await settle(contents, 400)

    return { tab: tab.id, scrolledTo: input.to, ...moved }
  }

  const point = input.ref ? await positionOf(contents, input.ref) : null

  const view = await send<{ cssLayoutViewport: { clientWidth: number; clientHeight: number } }>(
    contents,
    'Page.getLayoutMetrics',
  )
  const x = point?.x ?? Math.round(view.cssLayoutViewport.clientWidth / 2)
  const y = point?.y ?? Math.round(view.cssLayoutViewport.clientHeight / 2)

  await send(contents, 'Input.dispatchMouseEvent', {
    type: 'mouseWheel',
    x,
    y,
    deltaX: input.deltaX,
    deltaY: input.deltaY,
    button: 'none',
    buttons: 0,
  })
  await settle(contents, 400)

  return { tab: tab.id, scrolledBy: input.deltaY }
}

// At most this many CSS pixels tall: a 20 000px page makes an unusable image and a huge result.
const screenshotMaxHeight = 4_000

const pngOf = async (
  contents: WebContents,
  rect?: { x: number; y: number; width: number; height: number },
) => {
  // capturePage paints the window surface, which is the only capture that works while the window is
  // hidden; a CDP clip of something off-surface waits for a surface that never comes
  const image = rect ? await contents.capturePage(rect) : await contents.capturePage()

  return image.toPNG().toString('base64')
}

type Shot = {
  tab: string
  data: string
  url: string
  title: string
  region: 'viewport' | 'element' | 'page'
  element?: string
  /** The real page height when it was too tall to capture whole. */
  truncatedHeight?: number
}

export const screenshot = async (input: {
  sessionId: string
  tab?: string
  fullPage?: boolean
  ref?: string
}): Promise<Shot> => {
  const tab = targetOf(input.sessionId, input.tab)
  const contents = contentsOf(tab)
  const info = { tab: tab.id, url: contents.getURL(), title: contents.getTitle() }

  // A window paints its own page; a panel tab only paints while its view is mounted and the app
  // window itself is on screen
  if (!tab.window && (mounted !== tab.id || !host || !host.isVisible())) {
    throw new Error(
      'The page is not on screen: call action "show" so the panel shows it, then screenshot.',
    )
  }

  if (input.ref) {
    const box = await runInPage<{
      ok: boolean
      x?: number
      y?: number
      width?: number
      height?: number
      error?: string
    }>(contents, elementViewportBoxScript(input.ref))

    if (!box.ok || !box.width || !box.height) {
      throw new Error(box.error ?? `Ref ${input.ref} has no box to capture.`)
    }

    return {
      ...info,
      data: await pngOf(contents, {
        x: box.x ?? 0,
        y: box.y ?? 0,
        width: box.width,
        height: box.height,
      }),
      region: 'element',
      element: input.ref,
    }
  }

  if (!input.fullPage) {
    return { ...info, data: await pngOf(contents), region: 'viewport' }
  }

  const metrics = await send<{ cssContentSize: { width: number; height: number } }>(
    contents,
    'Page.getLayoutMetrics',
  )
  const wanted = Math.ceil(metrics.cssContentSize.height)
  const height = Math.min(wanted, screenshotMaxHeight)

  // A visible view captures beyond its viewport; a window has to grow to the page height first
  if (!tab.window) {
    const shot = await send<{ data: string }>(contents, 'Page.captureScreenshot', {
      format: 'png',
      fromSurface: true,
      captureBeyondViewport: true,
      clip: { x: 0, y: 0, width: Math.ceil(metrics.cssContentSize.width), height, scale: 1 },
    })

    return {
      ...info,
      data: shot.data,
      region: 'page',
      ...(wanted > height ? { truncatedHeight: wanted } : {}),
    }
  }

  const bounds = tab.window.getContentBounds()

  try {
    tab.window.setContentSize(bounds.width, height)
    // The page lays out again at the new height, so the surface has to paint before it is read
    await new Promise((resolve) => setTimeout(resolve, 500))

    return {
      ...info,
      data: await pngOf(contents),
      region: 'page',
      ...(wanted > height ? { truncatedHeight: wanted } : {}),
    }
  } finally {
    tab.window.setContentSize(bounds.width, bounds.height)
  }
}

export const evaluate = async (input: { sessionId: string; tab?: string; code: string }) => {
  const tab = targetOf(input.sessionId, input.tab)
  const contents = contentsOf(tab)
  const value = await contents.executeJavaScript(input.code, true)

  return { tab: tab.id, url: contents.getURL(), value }
}

export const goBack = async (sessionId: string, id?: string) => {
  const tab = targetOf(sessionId, id)
  const contents = contentsOf(tab)

  if (!contents.navigationHistory.canGoBack()) {
    throw new Error('There is no page to go back to.')
  }

  contents.navigationHistory.goBack()
  await settle(contents, settleTimeoutMs)

  return tabState(tab)
}

export const goForward = async (sessionId: string, id?: string) => {
  const tab = targetOf(sessionId, id)
  const contents = contentsOf(tab)

  if (!contents.navigationHistory.canGoForward()) {
    throw new Error('There is no page to go forward to.')
  }

  contents.navigationHistory.goForward()
  await settle(contents, settleTimeoutMs)

  return tabState(tab)
}

// Polls rather than holding an event listener: any one condition may come true.
export const waitFor = async (input: {
  sessionId: string
  tab?: string
  text?: string
  url?: string
  selector?: string
  state?: 'attached' | 'visible' | 'hidden'
  timeoutMs: number
  signal?: AbortSignal
}) => {
  const tab = targetOf(input.sessionId, input.tab)
  const contents = contentsOf(tab)
  const wantSelector = input.selector
    ? selectorStateScript(input.selector, input.state ?? 'attached')
    : ''
  const wantText = input.text ? textConditionScript(input.text) : ''
  const deadline = Date.now() + input.timeoutMs
  const pending: string[] = []

  while (Date.now() < deadline) {
    pending.length = 0

    if (input.url !== undefined) {
      if (contents.getURL().includes(input.url)) {
        return { tab: tab.id, matched: 'url', url: contents.getURL() }
      }

      pending.push(`the URL contains "${input.url}"`)
    }

    if (wantSelector) {
      if (await runInPage<boolean>(contents, wantSelector)) {
        return { tab: tab.id, matched: 'selector', selector: input.selector }
      }

      pending.push(`selector "${input.selector}" exists`)
    }

    if (wantText) {
      if (await runInPage<boolean>(contents, wantText)) {
        return { tab: tab.id, matched: 'text', text: input.text }
      }

      pending.push(`the text "${input.text}" appears`)
    }

    if (!input.url && !wantSelector && !wantText) {
      if (!contents.isLoading()) {
        return { tab: tab.id, matched: 'load', url: contents.getURL() }
      }

      pending.push('the page finishes loading')
    }

    await sleep(250, input.signal)
  }

  throw new Error(
    `Waited ${Math.round(input.timeoutMs / 1000)}s in tab ${tab.id} and none of this happened: ${pending.join('; ')}.`,
  )
}
