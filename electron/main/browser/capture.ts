import type { Capture, CaptureRead, ConsoleEntry, NetworkEntry, Tab } from './types.js'
import { isRecord } from '../../../shared/core/guards.js'

const captureLimit = 300
const entryTextLimit = 2_000
const secretParam = /token|key|secret|password|passwd|code|signature|sig|session|auth|credential/i

export const createConsoleCapture = (): Capture<ConsoleEntry> => ({
  entries: [],
  seq: 0,
  enabled: false,
  dropped: 0,
})

export const createNetworkCapture = (): Tab['network'] => ({
  entries: [],
  seq: 0,
  enabled: false,
  dropped: 0,
  pending: new Map(),
})

export const redactUrl = (value: string) => {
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

const pushCapture = <T>(capture: Capture<T>, entry: T) => {
  capture.entries.push(entry)

  if (capture.entries.length > captureLimit) {
    const overflow = capture.entries.length - captureLimit

    capture.entries.splice(0, overflow)
    capture.dropped += overflow
  }
}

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

const consoleText = (args: unknown) =>
  Array.isArray(args) ? args.map(remoteText).join(' ').slice(0, entryTextLimit) : ''

export const collect = (tab: Tab, method: string, params: Record<string, unknown>) => {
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

const limited = <T>(entries: readonly T[], limit?: number) => {
  const size = Math.max(1, Math.min(limit ?? 200, captureLimit))

  return { entries: entries.slice(-size), cut: Math.max(0, entries.length - size) }
}

export const readConsoleEntries = (tab: Tab, input: CaptureRead & { errorsOnly?: boolean }) => {
  const errorsOnly = input.errorsOnly === true
  const filter = input.filter?.toLowerCase() ?? ''
  const since = input.since ?? 0
  const matched = tab.console.entries.filter((entry) => {
    if (entry.seq <= since) {
      return false
    }

    if (errorsOnly && entry.level !== 'error' && entry.level !== 'assert') {
      return false
    }

    return !filter || entry.text.toLowerCase().includes(filter)
  })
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

export const readNetworkEntries = (tab: Tab, input: CaptureRead) => {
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
