import {
  app,
  BrowserWindow,
  clipboard,
  Menu,
  nativeTheme,
  shell,
  ipcMain,
  type BrowserWindowConstructorOptions,
  type WebContents,
} from 'electron'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { closeChatDatabase } from '../../shared/chat/chat-db.js'
import { isRecord } from '../../shared/core/guards.js'
import { ipcChannels } from '../../shared/ipc/channels.js'
import { titleBarHeight, type ChromeColors } from '../../shared/ipc/ipc-api.js'
import { settingsKeys } from '../../shared/settings/settings-keys.js'
import { readSettings } from '../../shared/settings/settings.js'
import { pilotHome } from '../../shared/storage/json-file.js'
import { setActiveSession } from './chat-run.js'
import { registerChatSessions } from './chat-sessions.js'
import { registerCliInstall } from './cli-install.js'
import { registerCredentials } from './credentials.js'
import { registerInstructions } from './instructions.js'
import { registerModelProviders } from './model-providers.js'
import { registerSettings } from './settings.js'
import { registerTools } from './tools/index.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

process.env.APP_ROOT = path.join(__dirname, '../..')

// Not userData: the installer owns that directory and wipes it on uninstall, and an update runs the
// uninstaller on the way through. Pinned here so the CLI, which cannot call app.getPath(), agrees.
process.env.PILOT_HOME ??= pilotHome(app.getPath('home'))

const RENDERER_DIST = path.join(process.env.APP_ROOT, 'dist')
const VITE_DEV_SERVER_URL = process.env.VITE_DEV_SERVER_URL

// Set application name for Windows 10+ notifications
if (process.platform === 'win32') {
  app.setAppUserModelId(app.getName())
}

if (!app.requestSingleInstanceLock()) {
  app.quit()
  process.exit(0)
}

Menu.setApplicationMenu(null)

let win: BrowserWindow | null = null

const preload = path.join(__dirname, '../preload/index.mjs')
const indexHtml = path.join(RENDERER_DIST, 'index.html')

const webPreferences = {
  preload,
  // The preload is bundled to CJS, and ESM preloads are unsupported in sandboxed renderers
  sandbox: true,
  contextIsolation: true,
  nodeIntegration: false,
}

const isInternalUrl = (url: string) =>
  url.startsWith(VITE_DEV_SERVER_URL ?? pathToFileURL(indexHtml).href)

// One policy for every webContents, including windows created later
app.on('web-contents-created', (_event, contents) => {
  // The app never leaves its own origin; external links go to the system browser
  contents.on('will-navigate', (event, url) => {
    if (isInternalUrl(url)) {
      return
    }
    event.preventDefault()
    if (url.startsWith('https:')) {
      void shell.openExternal(url)
    }
  })

  contents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https:')) {
      void shell.openExternal(url)
    }
    return { action: 'deny' }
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
    ? { backgroundColor: '#000000', symbolColor: '#ededed' }
    : { backgroundColor: '#f7f7f7', symbolColor: '#171717' }

const RESTORE_ROUTE_KEY = settingsKeys.startup.restoreRoute
const LAST_ROUTE_KEY = settingsKeys.startup.lastRoute

const initialRoute = () => {
  try {
    const settings = readSettings()
    const route = settings[RESTORE_ROUTE_KEY] === 'last' ? settings[LAST_ROUTE_KEY] : undefined

    return typeof route === 'string' &&
      route.startsWith('/') &&
      !route.startsWith('//') &&
      route.length <= 2048
      ? route
      : '/'
  } catch {
    return '/'
  }
}

async function createWindow() {
  const chrome = initialChrome()

  const options: BrowserWindowConstructorOptions = {
    title: 'Main window',
    titleBarStyle: 'hidden',
    show: false,
    // Windows paints uncovered pixels with this, so it follows the title bar instead of white
    backgroundColor: chrome.backgroundColor,
    minWidth: 375,
    minHeight: 667,
    webPreferences,
  }

  // macOS keeps traffic lights under 'hidden'; Windows/Linux need the overlay for any controls
  if (process.platform !== 'darwin') {
    options.titleBarOverlay = titleBarOverlay(chrome.symbolColor)
  }

  const mainWindow = new BrowserWindow(options)
  win = mainWindow

  // The renderer reports the real palette right after mount, so hold the window back until then
  mainWindow.once('ready-to-show', () => mainWindow.show())

  // Captured before the window goes: a closed window must not keep a conversation marked as watched
  const windowId = mainWindow.webContents.id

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

const senderWindow = (sender: WebContents) => BrowserWindow.fromWebContents(sender)

const colorPattern = /^#(?:[0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i

// `ipcMain.on` has no reply channel, so a bad payload would surface as an uncaught exception in the
// main process log instead of anywhere the renderer could report it.
const isChromeColors = (value: unknown): value is ChromeColors => {
  if (!isRecord(value)) {
    return false
  }

  const { backgroundColor, symbolColor } = value

  return (
    typeof backgroundColor === 'string' &&
    colorPattern.test(backgroundColor) &&
    typeof symbolColor === 'string' &&
    colorPattern.test(symbolColor)
  )
}

// The overlay glyphs and the window background are painted outside the renderer, so both follow the
// app theme only when told to
ipcMain.on(ipcChannels.window.setChromeColors, ({ sender }, chrome: unknown) => {
  if (!isChromeColors(chrome)) {
    return
  }

  const target = senderWindow(sender)
  if (!target) {
    return
  }

  if (process.platform !== 'darwin') {
    target.setTitleBarOverlay(titleBarOverlay(chrome.symbolColor))
  }

  target.setBackgroundColor(chrome.backgroundColor)
})

void app.whenReady().then(() => {
  registerCliInstall()
  registerSettings()
  registerCredentials()
  registerModelProviders()
  registerTools()

  // The renderer's navigator.clipboard can silently fail in a packaged build, so replies are copied
  // through the main process, where the write is synchronous and always succeeds
  ipcMain.handle(ipcChannels.clipboard.writeText, (_event, text: unknown) => {
    clipboard.writeText(typeof text === 'string' ? text : '')
  })
  registerInstructions()
  registerChatSessions()
  return createWindow()
})

// Checkpointed and closed on the way out: the next launch then finds no journal to recover from
app.on('before-quit', () => {
  closeChatDatabase()
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit()
  }
})

app.on('second-instance', () => {
  if (win) {
    // Focus on the main window if the user tried to open another
    if (win.isMinimized()) {
      win.restore()
    }
    win.focus()
  }
})

app.on('activate', () => {
  const allWindows = BrowserWindow.getAllWindows()
  if (allWindows.length) {
    allWindows[0].focus()
  } else {
    void createWindow()
  }
})
