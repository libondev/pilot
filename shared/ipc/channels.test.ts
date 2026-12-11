import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vite-plus/test'
import { ipcChannels } from './channels.js'

/**
 * Asserts the wiring around the channel table; a channel added on one side only fails here, not at
 * runtime.
 */
const declared = (): string[] =>
  Object.entries(ipcChannels).flatMap(([group, keys]) =>
    Object.keys(keys).map((key) => `${group}.${key}`),
  )

const channelPattern = (call: string) =>
  new RegExp(`${call}\\(\\s*ipcChannels\\.([A-Za-z0-9_]+)\\.([A-Za-z0-9_]+)`, 'g')

const genericCallPattern = (call: string) =>
  new RegExp(`${call}(?:<[^\\n]*?>)?\\(\\s*ipcChannels\\.([A-Za-z0-9_]+)\\.([A-Za-z0-9_]+)`, 'g')

const channelsIn = (source: string, pattern: RegExp) =>
  new Set([...source.matchAll(pattern)].map((match) => `${match[1]}.${match[2]}`))

const mainSources = (dir: string): string[] => {
  const files: string[] = []

  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)

    if (entry.isDirectory()) {
      files.push(...mainSources(path))
    } else if (entry.name.endsWith('.ts')) {
      files.push(readFileSync(path, 'utf8'))
    }
  }

  return files
}

describe('ipc wiring', () => {
  const preload = readFileSync('electron/preload/index.ts', 'utf8')
  const main = mainSources('electron/main').join('\n')

  const handlers = channelsIn(main, channelPattern('ipcMain\\.handle'))
  const listeners = channelsIn(main, channelPattern('ipcMain\\.on'))
  const pushed = new Set([
    ...channelsIn(main, channelPattern('broadcastToWindows')),
    ...channelsIn(main, channelPattern('webContents\\.send')),
  ])

  const invoked = channelsIn(preload, genericCallPattern('invoke'))
  // The preload wraps `send`/`invoke` with the `plain()` unwrap; both spellings count.
  const sent = new Set([
    ...channelsIn(preload, channelPattern('ipcRenderer\\.send')),
    ...channelsIn(preload, channelPattern('(?<![\\w.])send')),
  ])
  const subscribed = channelsIn(preload, genericCallPattern('subscribe'))
  const exposed = new Set([...invoked, ...sent, ...subscribed])

  it('exposes every declared channel to the renderer', () => {
    // Both sides have to be non-empty, or the checks below would pass on nothing.
    expect(declared().length).toBeGreaterThan(100)
    expect(invoked.size).toBeGreaterThan(50)
    expect(handlers.size).toBeGreaterThan(50)
    expect(pushed.size).toBeGreaterThan(0)
    expect(subscribed.size).toBeGreaterThan(0)

    expect(declared().filter((channel) => !exposed.has(channel))).toEqual([])
  })

  it('has a handler for every invoked channel', () => {
    expect([...invoked].filter((channel) => !handlers.has(channel))).toEqual([])
  })

  it('has a listener for every sent channel', () => {
    expect([...sent].filter((channel) => !listeners.has(channel))).toEqual([])
  })

  it('has a subscriber for every pushed event', () => {
    expect([...subscribed].filter((channel) => !pushed.has(channel))).toEqual([])
  })

  it('does not register a handler the renderer never invokes', () => {
    expect([...handlers].filter((channel) => !invoked.has(channel))).toEqual([])
  })
})
