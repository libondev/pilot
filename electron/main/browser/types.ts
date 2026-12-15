import type { BrowserWindow as BrowserWindowType, WebContents } from 'electron'
import { browserPartition } from '../../../shared/ipc/ipc-api.js'

export const navigationTimeoutMs = 30_000
export const settleTimeoutMs = 4_000
export const attachTimeoutMs = 10_000
export const screenshotTimeoutMs = 8_000
// At most this many CSS pixels tall: a 20 000px page makes an unusable image and a huge result.
export const screenshotMaxHeight = 4_000
// A click this recent is a real user handover; anything else that grabs focus is returned to Pilot.
export const keyboardHandoverMs = 250
export const popupViewport = { width: 1024, height: 760 }
export const maxTabsPerSession = 4
// A background tab no tool or user touches for this long gives its renderer back.
export const idleTabMs = 15 * 60 * 1000
export const idleSweepMs = 5 * 60 * 1000

export const partition = browserPartition
// Tabs the user opened from the panel; no conversation owns them, so no agent may act on them.
export const panelSession = 'panel'

// No preload, no Node, and devtools off because an open devtools cannot share a CDP target.
export const browserPreferences = {
  partition,
  sandbox: true,
  contextIsolation: true,
  nodeIntegration: false,
  devTools: false,
  webviewTag: false,
  // Background guests keep painting and taking input while off-panel.
  backgroundThrottling: false,
}

export type Inspect = {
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

export type Rect = { ok: boolean; x?: number; y?: number; disabled?: boolean; error?: string }
export type Outcome = { ok: boolean; error?: string; value?: string }

export type PendingGuest = {
  promise: Promise<WebContents>
  resolve: (contents: WebContents) => void
  reject: (error: Error) => void
  timer: ReturnType<typeof setTimeout>
}

export type DownloadRecord = {
  name: string
  path: string
  url: string
  state: string
  bytes: number
}

export type ConsoleEntry = {
  seq: number
  at: string
  level: string
  text: string
}

export type NetworkEntry = {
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

export type Capture<T> = { entries: T[]; seq: number; enabled: boolean; dropped: number }

export type CaptureRead = {
  sessionId: string
  tab?: string
  since?: number
  limit?: number
  filter?: string
  clear?: boolean
}

export type Tab = {
  id: string
  sessionId: string
  /** Shows as a tab in the right panel; pages an agent opens stay out of the strip. */
  listed: boolean
  guest?: WebContents
  window?: BrowserWindowType
  attaching?: PendingGuest
  popups: string[]
  refused: string
  touchedAt: number
  pendingUrl?: string
  gesturedAt?: number
  console: Capture<ConsoleEntry>
  network: Capture<NetworkEntry> & {
    pending: Map<string, { entry: NetworkEntry; startedAt: number }>
  }
  downloads: DownloadRecord[]
}

export type Shot = {
  tab: string
  data: string
  url: string
  title: string
  region: 'viewport' | 'element' | 'page'
  element?: string
  /** The real page height when it was too tall to capture whole. */
  truncatedHeight?: number
}
