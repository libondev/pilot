import { cleanupSessionResources } from '@earendil-works/pi-ai/session-resources'
import {
  app,
  BrowserWindow,
  dialog,
  Menu,
  nativeImage,
  nativeTheme,
  shell,
  Tray,
  ipcMain,
  type BrowserWindowConstructorOptions,
  type MenuItemConstructorOptions,
} from 'electron'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { closeChatDatabase } from '../../shared/chat/chat-db.js'
import { pruneChatDrafts } from '../../shared/chat/chat-store.js'
import { isRecord } from '../../shared/core/guards.js'
import { ipcChannels } from '../../shared/ipc/channels.js'
import {
  titleBarHeight,
  type ChromeColors,
  type ContextMenuText,
  type QuitPromptText,
  type TrayText,
} from '../../shared/ipc/ipc-api.js'
import { isMac, isWindows } from '../../shared/platform.js'
import { settingsKeys } from '../../shared/settings/settings-keys.js'
import { registerAgents } from './agents.js'
import { registerBackground } from './background/ipc.js'
import { stopAllBackground } from './background/registry.js'
import { isHttpUrl } from './browser/cdp.js'
import {
  disposeBrowser,
  guardBrowserWebview,
  ownsBrowserContents,
  registerBrowser,
  setBrowserBackdrop,
} from './browser/index.js'
import { resumeActiveSession, setActiveSession, suspendActiveSession } from './chat-broadcast.js'
import { stopInstance } from './chat-instance.js'
import { flushRuns } from './chat-run.js'
import { registerChatSessions } from './chat-sessions.js'
import { sweepSnapshots } from './checkpoints.js'
import { registerCliInstall } from './cli-install.js'
import { registerCommands } from './commands.js'
import { registerCredentials } from './credentials.js'
import { registerDownloads } from './downloads.js'
import { registerFilePreview, registerPreviewScheme } from './file-preview.js'
import { registerGitDiff } from './git-diff.js'
import { dispatch } from './hooks/dispatch.js'
import { registerHooks, stopHooks } from './hooks/index.js'
import { clearAllSessionHooks } from './hooks/session-hooks.js'
import { registerInstructions } from './instructions.js'
import { logError, logInfo, registerLogs } from './log.js'
import { registerMcp, startMcpServers, stopMcpServers } from './mcp/manager.js'
import { setModelCatalogClient } from './model-catalog.js'
import { registerModelProviders } from './model-providers.js'
import { registerSleepBlocker, stopSleepBlocker } from './power-save.js'
import { codespacesWithActiveWork } from './quit-codespaces.js'
import { currentSettings } from './settings-store.js'
import { registerSettings } from './settings.js'
import { disposeSkillSources } from './skill-remote.js'
import { registerSkills } from './skills.js'
import { registerSourceTrash } from './source-trash.js'
import { registerSquads } from './squads.js'
import { prepareToolPath } from './tool-path.js'
import { registerTools } from './tools/index.js'
import { warmProxyEnv } from './tools/proxy-env.js'
import { registerAgentUi } from './ui-bridge.js'
import { registerUpdates } from './updates.js'
import { registerWorkspaceFiles } from './workspace-files.js'
import { registerWorkspaceConnections } from './workspace/ipc.js'
import { closeAllPortForwards } from './workspace/port-forward.js'
import { resetWorkspaceConnection } from './workspace/registry.js'
import { stopCodespace } from './workspace/transports/codespace.js'

declare const __APP_ID__: string

const __dirname = path.dirname(fileURLToPath(import.meta.url))

const APP_ROOT = path.join(__dirname, '../..')
process.env.APP_ROOT = APP_ROOT

// The log is the only place a packaged build can leave these: the monitor keeps Electron's own
// handling of an exception, and a rejected promise is logged while the app keeps running.
process.on('uncaughtExceptionMonitor', (error) => {
  logError('app', 'uncaught exception in the main process', error)
})

process.on('unhandledRejection', (reason) => {
  logError('app', 'unhandled rejection in the main process', reason)
})

const RENDERER_DIST = path.join(APP_ROOT, 'dist')
const IS_DEBUG_MODE = process.env.DEBUG_MODE === 'true'
const VITE_DEV_SERVER_URL = process.env.VITE_DEV_SERVER_URL

// A packaged build copies build/icons to resources/icons; dev reads the project folder. The window
// could borrow the executable's icon, but in dev that executable is Electron's.
const ICON_DIR = app.isPackaged
  ? path.join(process.resourcesPath, 'icons')
  : path.join(APP_ROOT, 'build', 'icons')

const iconFile = (size: number) => path.join(ICON_DIR, `${size}x${size}.png`)

if (isWindows) {
  app.setAppUserModelId(__APP_ID__)
}

if (IS_DEBUG_MODE && VITE_DEV_SERVER_URL) {
  app.setPath('userData', `${app.getPath('userData')}-dev`)
}

if (!app.requestSingleInstanceLock()) {
  app.quit()
  process.exit(0)
}

registerPreviewScheme()

// Chromium's QUIC blackhole recovery takes >20s before falling back to HTTP/2, which trips our 15s
// fetch timeouts on networks that drop UDP 443.
app.commandLine.appendSwitch('disable-quic')
// Keep Chromium compositing background <webview> tabs when another OS window covers Pilot.
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion')

// macOS delivers Cmd+C/X/V through the application menu, so without one the page never sees them and
// a packaged build has no Electron default menu to fall back on. Windows and Linux handle those keys
// in the renderer, where a menu bar would only crowd the hidden title bar.
const installApplicationMenu = () => {
  if (!isMac) {
    Menu.setApplicationMenu(null)
    return
  }

  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      {
        label: app.getName(),
        submenu: [
          { role: 'about' },
          { type: 'separator' },
          { role: 'hide' },
          { role: 'hideOthers' },
          { role: 'unhide' },
          { type: 'separator' },
          { role: 'quit' },
        ],
      },
      // Clipboard roles only: a menu accelerator never reaches the page, and the code editor and the
      // composer own undo, redo and select-all through their own keymaps.
      {
        label: 'Edit',
        submenu: [
          { role: 'cut' },
          { role: 'copy' },
          { role: 'paste' },
          { role: 'pasteAndMatchStyle' },
        ],
      },
      {
        label: 'Window',
        submenu: [{ role: 'minimize' }, { role: 'zoom' }, { role: 'front' }],
      },
    ]),
  )
}

installApplicationMenu()

// Read on every right-click: the menu is built then, so a language change needs no rebuild
let contextMenuText: ContextMenuText = { cut: 'Cut', copy: 'Copy', paste: 'Paste' }

let win: BrowserWindow | null = null
let mcpStarted = false

// Spawning stdio servers competes for the event loop with the window's first render, so it starts
// once that frame is on screen.
const startMcpOnce = () => {
  if (mcpStarted) {
    return
  }

  mcpStarted = true
  setTimeout(startMcpServers, 0)
}

const preload = path.join(__dirname, '../preload/index.mjs')
const indexHtml = path.join(RENDERER_DIST, 'index.html')

const webPreferences = {
  preload,
  // The preload is bundled to CJS, and ESM preloads are unsupported in sandboxed renderers
  sandbox: true,
  contextIsolation: true,
  nodeIntegration: false,
  webviewTag: true,
  // Required for Chromium's built-in PDF viewer inside file preview iframes
  plugins: true,
}

const isInternalUrl = (url: string) =>
  url.startsWith(VITE_DEV_SERVER_URL ?? pathToFileURL(indexHtml).href)

// One policy for every webContents, including windows created later
app.on('web-contents-created', (_event, contents) => {
  // The built-in browser is a window that is meant to leave Pilot's origin: it is a browser. Every
  // other window is the app, and the app never navigates away from itself.
  if (ownsBrowserContents(contents)) {
    return
  }

  // External links go to the system browser
  contents.on('will-navigate', (event, url) => {
    if (isInternalUrl(url)) {
      return
    }
    event.preventDefault()
    if (isHttpUrl(url)) {
      void shell.openExternal(url)
    }
  })

  contents.setWindowOpenHandler(({ url }) => {
    if (isHttpUrl(url)) {
      void shell.openExternal(url)
    }
    return { action: 'deny' }
  })

  contents.on('will-attach-webview', (event, guestPreferences, params) => {
    guardBrowserWebview(event, guestPreferences, params)
  })

  contents.setZoomMode('disabled')

  void contents.setVisualZoomLevelLimits(1, 1).catch(() => {})

  // Clipboard only: undo, redo and select-all would run as native commands and bypass the editors'
  // own history and selection. A menu with nothing to offer stays closed.
  contents.on('context-menu', (_menuEvent, params) => {
    const items: MenuItemConstructorOptions[] = []

    if (params.isEditable) {
      items.push({
        label: contextMenuText.cut,
        enabled: params.editFlags.canCut,
        click: () => contents.cut(),
      })
    }

    if (params.isEditable ? params.editFlags.canCopy : params.selectionText.trim() !== '') {
      items.push({ label: contextMenuText.copy, click: () => contents.copy() })
    }

    if (params.isEditable) {
      items.push({
        label: contextMenuText.paste,
        enabled: params.editFlags.canPaste,
        click: () => contents.paste(),
      })
    }

    if (!items.some((item) => item.enabled !== false)) {
      return
    }

    Menu.buildFromTemplate(items).popup({
      window: BrowserWindow.fromWebContents(contents) ?? undefined,
    })
  })
})

// The page paints the caption strip itself, so the overlay stays transparent and follows the theme
const titleBarOverlay = (symbolColor: string) => ({
  color: '#00000000',
  symbolColor,
  height: titleBarHeight,
})

// pxd's light and dark background/foreground pairs. The renderer reports the real tokens right after
// mount, but the window exists before that, so a dark-theme user would otherwise see a light flash.
const initialChrome = (): ChromeColors =>
  nativeTheme.shouldUseDarkColors
    ? { backgroundColor: '#000000', symbolColor: '#ededed', pageBackground: '#0a0a0a' }
    : { backgroundColor: '#f7f7f7', symbolColor: '#171717', pageBackground: '#ffffff' }

const RESTORE_ROUTE_KEY = settingsKeys.startup.restoreRoute
const LAST_ROUTE_KEY = settingsKeys.startup.lastRoute

const initialRoute = () => {
  const settings = currentSettings()
  const route = settings[RESTORE_ROUTE_KEY] === 'last' ? settings[LAST_ROUTE_KEY] : undefined

  return typeof route === 'string' &&
    route.startsWith('/') &&
    !route.startsWith('//') &&
    route.length <= 2048
    ? route
    : '/'
}

const KEEP_IN_TRAY_KEY = settingsKeys.window.keepInTray

// Read at close time rather than cached, so the switch applies to the next close without a round trip.
// A key that was never written follows the schema's default of true, so only an explicit false quits.
const keepsInTray = () => currentSettings()[KEEP_IN_TRAY_KEY] !== false

// Set on the way out; the window's close handler must not turn a quit back into a hide
let quitting = false
let tray: Tray | null = null
let trayOpening: Promise<void> | null = null

// Overwritten by the renderer as soon as it knows the locale, which is long before a tray can exist
let trayText: TrayText = { show: app.getName(), quit: 'Quit' }

// Native dialog text for quitting while Codespaces still have work running; the renderer updates it with locale
let quitPromptText: QuitPromptText = {
  title: 'Tasks are still running on these Codespaces',
  message:
    'These Codespaces still have sessions, background processes, or port forwards running: {names}',
  detail:
    'Stop them to avoid billing for running time. Stopping ends their running processes and keeps files. Keeping them running leaves them active and billed.',
  stop: 'Stop and quit',
  keep: 'Keep running and quit',
  cancel: 'Cancel',
}

const trayMenu = () =>
  Menu.buildFromTemplate([
    { label: trayText.show, click: () => showWindow() },
    { type: 'separator' },
    { label: trayText.quit, click: () => app.quit() },
  ])

const createTray = async () => {
  // macOS draws a 1x 16px status item; Windows and Linux scale the 32px source for their DPI.
  const shipped = nativeImage.createFromPath(iconFile(isMac ? 16 : 32))
  const icon = shipped.isEmpty()
    ? await app.getFileIcon(process.execPath, {
        size: isMac ? 'small' : 'normal',
      })
    : shipped
  const created = new Tray(icon)

  tray = created
  created.setToolTip(app.getName())
  created.setContextMenu(trayMenu())
  created.on('click', () => showWindow())
}

// A second close while the icon is still resolving awaits the same creation instead of making another
const openTray = async () => {
  if (tray) {
    return
  }

  try {
    await (trayOpening ??= createTray())
  } catch (cause) {
    trayOpening = null
    throw cause
  }
}

const closeTray = () => {
  tray?.destroy()
  tray = null
  trayOpening = null
}

const showWindow = () => {
  closeTray()

  if (!win) {
    void createWindow()
    return
  }

  if (win.isMinimized()) {
    win.restore()
  }

  win.show()
  win.focus()
}

async function createWindow() {
  const chrome = initialChrome()

  const options: BrowserWindowConstructorOptions = {
    title: 'Main window',
    titleBarStyle: 'hidden',
    icon: iconFile(256),
    show: false,
    // Windows paints uncovered pixels with this, so it follows the title bar instead of white
    backgroundColor: chrome.backgroundColor,
    minWidth: 375,
    minHeight: 667,
    webPreferences,
  }

  // macOS keeps traffic lights under 'hidden'; Windows/Linux need the overlay for any controls
  if (isMac) {
    options.trafficLightPosition = { x: 16, y: (titleBarHeight - 12) / 2 - 2 }
  } else {
    options.titleBarOverlay = titleBarOverlay(chrome.symbolColor)
  }

  const mainWindow = new BrowserWindow(options)
  win = mainWindow

  mainWindow.once('ready-to-show', () => {
    mainWindow.show()
    startMcpOnce()
  })

  // Captured before the window goes: a closed window must not keep a conversation marked as watched
  const windowId = mainWindow.webContents.id

  mainWindow.on('close', (event) => {
    if (quitting || !keepsInTray()) {
      return
    }

    event.preventDefault()
    mainWindow.hide()
    // Without an icon the window could never be brought back, so give it back instead of stranding it
    void openTray().catch(() => showWindow())
  })

  // In the tray the window shows nothing, so a reply that finishes meanwhile stays unread
  mainWindow.on('hide', () => setActiveSession(windowId, null))

  // Minimized is not hidden: the window keeps its page, but nobody is reading it
  mainWindow.on('minimize', () => suspendActiveSession(windowId))
  mainWindow.on('restore', () => resumeActiveSession(windowId))

  mainWindow.on('closed', () => {
    setActiveSession(windowId, null)

    if (win === mainWindow) {
      win = null
    }
  })

  const route = initialRoute()

  if (VITE_DEV_SERVER_URL) {
    void mainWindow.loadURL(`${VITE_DEV_SERVER_URL}#${route}`)
    mainWindow.webContents.openDevTools()
  } else {
    void mainWindow.loadFile(indexHtml, { hash: route })
  }
}

const colorPattern = /^#(?:[0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i

// `ipcMain.on` has no reply channel, so a bad payload would surface as an uncaught exception in the
// main process log instead of anywhere the renderer could report it.
const isChromeColors = (value: unknown): value is ChromeColors => {
  if (!isRecord(value)) {
    return false
  }

  const { backgroundColor, symbolColor, pageBackground } = value

  return (
    typeof backgroundColor === 'string' &&
    colorPattern.test(backgroundColor) &&
    typeof symbolColor === 'string' &&
    colorPattern.test(symbolColor) &&
    typeof pageBackground === 'string' &&
    colorPattern.test(pageBackground)
  )
}

// The overlay glyphs and the window background are painted outside the renderer, so both follow the
// app theme only when told to
ipcMain.on(ipcChannels.window.setChromeColors, ({ sender }, chrome: unknown) => {
  if (!isChromeColors(chrome)) {
    return
  }

  const target = BrowserWindow.fromWebContents(sender)
  if (!target) {
    return
  }

  if (!isMac) {
    target.setTitleBarOverlay(titleBarOverlay(chrome.symbolColor))
  }

  target.setBackgroundColor(chrome.backgroundColor)
  setBrowserBackdrop(chrome.pageBackground)
})

const isTrayText = (value: unknown): value is TrayText =>
  isRecord(value) && typeof value.show === 'string' && typeof value.quit === 'string'

// The tray menu is drawn by the OS, so its text arrives from the renderer in the active language
ipcMain.on(ipcChannels.window.setTrayText, (_event, text: unknown) => {
  if (!isTrayText(text)) {
    return
  }

  trayText = text
  tray?.setContextMenu(trayMenu())
})

const isQuitPromptText = (value: unknown): value is QuitPromptText =>
  isRecord(value) &&
  ['title', 'message', 'detail', 'stop', 'keep', 'cancel'].every(
    (key) => typeof value[key] === 'string',
  )

ipcMain.on(ipcChannels.window.setQuitText, (_event, text: unknown) => {
  if (!isQuitPromptText(text)) {
    return
  }

  quitPromptText = text
})

const isContextMenuText = (value: unknown): value is ContextMenuText =>
  isRecord(value) &&
  typeof value.cut === 'string' &&
  typeof value.copy === 'string' &&
  typeof value.paste === 'string'

// The page's context menu is drawn by the OS too, and built per right-click, so storing the text is
// all a language change needs
ipcMain.on(ipcChannels.window.setContextMenuText, (_event, text: unknown) => {
  if (!isContextMenuText(text)) {
    return
  }

  contextMenuText = text
})

void app.whenReady().then(async () => {
  registerLogs()
  registerUpdates()
  logInfo('app', 'started', {
    version: app.getVersion(),
    platform: process.platform,
    arch: process.arch,
  })
  registerCliInstall()
  registerDownloads()
  registerSettings()
  registerSleepBlocker()
  registerCredentials()
  registerModelProviders()
  registerMcp()
  registerTools()
  registerBrowser({ host: () => win })
  registerAgentUi()
  registerInstructions()
  registerSkills()
  registerAgents()
  registerSquads()
  registerCommands()
  registerSourceTrash()
  registerWorkspaceFiles()
  registerWorkspaceConnections()
  registerFilePreview()
  registerGitDiff()
  registerHooks()
  registerBackground()
  registerChatSessions()

  await createWindow()

  prepareToolPath()
  warmProxyEnv()

  // Defer housekeeping past window paint so startup I/O never competes with the first frame.
  setTimeout(() => {
    sweepSnapshots()

    try {
      pruneChatDrafts()
    } catch (error) {
      logError('chat', 'failed to prune abandoned drafts', error)
    }
  }, 5000).unref()
  setInterval(sweepSnapshots, 6 * 60 * 60 * 1000).unref()

  // Names this app to models.dev; the catalog itself is pulled only when the provider form lists models
  setModelCatalogClient(app.getVersion())
})

// Electron does not await an async listener; the wait is bounded so a hung close cannot block quit.
let cleanedUp = false
let quitStarting = false

const startQuitCleanup = () => {
  stopSleepBlocker()
  closeTray()
  closeAllPortForwards()

  void Promise.race([
    Promise.all([
      stopMcpServers().catch((error) => logError('mcp', 'failed to stop servers on quit', error)),
      stopAllBackground().catch((error) =>
        logError('background', 'failed to stop background processes on quit', error),
      ),
      Promise.resolve(disposeBrowser()),
      disposeSkillSources(),
      dispatch(
        'SessionEnd',
        { hook_event_name: 'SessionEnd', reason: 'other' },
        {
          signal: new AbortController().signal,
          sessionId: '',
          cwd: process.cwd(),
          roots: [],
        },
      ),
    ]),
    new Promise<void>((resolve) => setTimeout(resolve, 3000)),
  ]).finally(() => {
    cleanedUp = true

    stopHooks()
    clearAllSessionHooks()

    // A reply in flight is snapshotted once a second, and quitting is the one moment that can be
    // forced: without this the text after the last snapshot dies with the process
    flushRuns()

    try {
      // Before the database closes: another instance reading this one's open run must see it as dead
      stopInstance()
    } catch (error) {
      logError('chat', 'failed to unregister the instance', error)
    }

    try {
      cleanupSessionResources()
    } catch (error) {
      logError('chat', 'failed to release provider resources', error)
    }

    // A database that cannot close must not leave the quit prevented forever
    try {
      closeChatDatabase()
    } finally {
      app.quit()
    }
  })
}

const promptStopCodespaces = async (names: string): Promise<number> => {
  const options = {
    type: 'warning' as const,
    title: quitPromptText.title,
    message: quitPromptText.message.replaceAll('{names}', names),
    detail: quitPromptText.detail,
    buttons: [quitPromptText.stop, quitPromptText.keep, quitPromptText.cancel],
    defaultId: 2,
    cancelId: 2,
    noLink: true,
  }

  return win && win.isVisible()
    ? (await dialog.showMessageBox(win, options)).response
    : (await dialog.showMessageBox(options)).response
}

app.on('before-quit', (event) => {
  quitting = true

  if (cleanedUp) {
    return
  }

  event.preventDefault()

  if (quitStarting) {
    return
  }

  quitStarting = true

  void (async () => {
    const running = codespacesWithActiveWork()

    if (running.length > 0) {
      const names = running.map((connection) => connection.name || connection.codespace).join(', ')
      const response = await promptStopCodespaces(names)

      if (response === 2) {
        quitting = false
        quitStarting = false

        if (!win) {
          void createWindow()
        }

        return
      }

      if (response === 0) {
        await Promise.allSettled(
          running.map(async (connection) => {
            try {
              await stopCodespace(connection, AbortSignal.timeout(20_000))
              resetWorkspaceConnection(connection.id, {
                state: 'unavailable',
                reason: 'codespace_stopped',
                message: `Codespace ${connection.codespace} is stopped.`,
              })
            } catch (error) {
              logError(
                'workspace',
                `failed to stop codespace ${connection.codespace} before quit`,
                error,
              )
            }
          }),
        )
      }
    }

    startQuitCleanup()
  })().catch((error) => {
    logError('app', 'failed to prepare quit', error)
    startQuitCleanup()
  })
})

app.on('window-all-closed', () => {
  if (!isMac) {
    app.quit()
  }
})

// A second launch and the macOS dock both mean "show me the app", which a hidden window has to undo
app.on('second-instance', () => {
  showWindow()
})

app.on('activate', () => {
  showWindow()
})
