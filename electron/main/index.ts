import type { ChromeColors } from '../electron-env'
import {
  app,
  BrowserWindow,
  Menu,
  shell,
  ipcMain,
  type BrowserWindowConstructorOptions,
  type WebContents,
} from 'electron'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { settingsKeys } from '../../shared/settings-keys.js'
import { readSettings } from '../../shared/settings.js'
import { registerChatSessions } from './chat-sessions.js'
import { registerCliInstall } from './cli-install.js'
import { registerCredentials } from './credentials.js'
import { registerModelProviders } from './model-providers.js'
import { registerSettings } from './settings.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

process.env.APP_ROOT = path.join(__dirname, '../..')

// Not userData: the installer owns that directory and wipes it on uninstall, and an update runs the
// uninstaller on the way through. Pinned here so the CLI, which cannot call app.getPath(), agrees.
process.env.PILOT_HOME ??= path.join(app.getPath('home'), '.pilot')

export const MAIN_DIST = path.join(process.env.APP_ROOT, 'dist-electron')
export const RENDERER_DIST = path.join(process.env.APP_ROOT, 'dist')
export const VITE_DEV_SERVER_URL = process.env.VITE_DEV_SERVER_URL

process.env.VITE_PUBLIC = VITE_DEV_SERVER_URL
  ? path.join(process.env.APP_ROOT, 'public')
  : RENDERER_DIST

// Disable GPU Acceleration for Windows 7
if (process.platform === 'win32' && os.release().startsWith('6.1')) {
  app.disableHardwareAcceleration()
}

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

const TITLE_BAR_HEIGHT = 40

// The page paints the caption strip itself, so the overlay stays transparent and follows the theme
const titleBarOverlay = (symbolColor: string) => ({
  color: '#00000000',
  symbolColor,
  height: TITLE_BAR_HEIGHT,
})

// Initial colors, mirroring pxd's light theme; the renderer re-syncs them after it mounts
const initialChrome: ChromeColors = { backgroundColor: '#f7f7f7', symbolColor: '#171717' }

const RESTORE_ROUTE_KEY = settingsKeys.startup.restoreRoute
const LAST_ROUTE_KEY = settingsKeys.startup.lastRoute

const initialRoute = () => {
  try {
    const settings = readSettings()
    const route = settings[RESTORE_ROUTE_KEY] === 'last' ? settings[LAST_ROUTE_KEY] : undefined

    return route?.startsWith('/') && !route.startsWith('//') && route.length <= 2048 ? route : '/'
  } catch {
    return '/'
  }
}

async function createWindow() {
  const options: BrowserWindowConstructorOptions = {
    title: 'Main window',
    titleBarStyle: 'hidden',
    show: false,
    // Windows paints uncovered pixels with this, so it follows the title bar instead of white
    backgroundColor: initialChrome.backgroundColor,
    minWidth: 375,
    minHeight: 667,
    // icon: path.join(process.env.VITE_PUBLIC, 'favicon.ico'),
    webPreferences,
  }

  // macOS keeps traffic lights under 'hidden'; Windows/Linux need the overlay for any controls
  if (process.platform !== 'darwin') {
    options.titleBarOverlay = titleBarOverlay(initialChrome.symbolColor)
  }

  const mainWindow = new BrowserWindow(options)
  win = mainWindow

  // The renderer reports the real palette right after mount, so hold the window back until then
  mainWindow.once('ready-to-show', () => mainWindow.show())

  mainWindow.on('closed', () => {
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

// The overlay glyphs and the window background are painted outside the renderer, so both follow the
// app theme only when told to
ipcMain.on('window:set-chrome-colors', ({ sender }, chrome: ChromeColors) => {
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
  registerChatSessions()
  return createWindow()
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
