import type { WebContents } from 'electron'
import { existsSync, statSync } from 'node:fs'
import { withTimeout } from '../../../shared/core/timeout.js'
import {
  createConsoleCapture,
  createNetworkCapture,
  readConsoleEntries,
  readNetworkEntries,
} from './capture.js'
import {
  absoluteUrl,
  afterAction,
  loaded,
  quietUntil,
  runInPage,
  send,
  settle,
  sleep,
  withStop,
} from './cdp.js'
import {
  bodyTextScript,
  deepFindScript,
  elementViewportBoxScript,
  filesOfScript,
  focusScript,
  inspectScript,
  markScript,
  rectScript,
  scrollToScript,
  selectScript,
  selectorStateScript,
  snapshotScript,
  textConditionScript,
  unmarkScript,
} from './page-script.js'
import {
  beginTabLoad,
  contentsOf,
  ensureActiveTab,
  ensureTab,
  resolveHost,
  tabState,
  tabs,
  targetOf,
  withBackgroundFocus,
} from './tabs.js'
import {
  screenshotMaxHeight,
  screenshotTimeoutMs,
  settleTimeoutMs,
  type CaptureRead,
  type Inspect,
  type Outcome,
  type Rect,
  type Shot,
} from './types.js'

const positionOf = async (contents: WebContents, ref: string) => {
  const rect = await runInPage<Rect>(contents, rectScript(ref))

  if (!rect.ok || typeof rect.x !== 'number' || typeof rect.y !== 'number') {
    throw new Error(rect.error ?? `Ref ${ref} could not be located.`)
  }

  return { x: rect.x, y: rect.y, disabled: rect.disabled === true }
}

const requireElement = async (contents: WebContents, ref: string) => {
  const info = await runInPage<Inspect>(contents, inspectScript(ref))

  if (!info.ok) {
    throw new Error(info.error ?? `Ref ${ref} could not be inspected.`)
  }

  return info
}

const requireInteractive = async (contents: WebContents, ref: string) => {
  const info = await requireElement(contents, ref)

  if (info.disabled) {
    throw new Error(`Ref ${ref} is disabled.`)
  }

  // Clicking a file input opens a native OS dialog; file attachments must go through action "upload".
  if (info.file) {
    throw new Error(
      `Ref ${ref} is a file input. A person picks the file: use action "upload" with a path from the workspace.`,
    )
  }

  return info
}

const buttonFlags = { left: 1, right: 2 } as const

const dispatchClick = async (
  contents: WebContents,
  x: number,
  y: number,
  button: 'left' | 'right',
) => {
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
    clickCount: 1,
  })
  await send(contents, 'Input.dispatchMouseEvent', {
    type: 'mouseReleased',
    x,
    y,
    button,
    buttons: 0,
    clickCount: 1,
  })
}

export const navigate = async (input: {
  sessionId: string
  url: string
  tab?: string
  signal?: AbortSignal
}) => {
  const url = absoluteUrl(input.url)
  const tab = input.tab
    ? await ensureTab(input.sessionId, input.tab)
    : await ensureActiveTab(input.sessionId)
  const contents = contentsOf(tab)

  beginTabLoad(tab, url)

  const stopLoad = () => {
    try {
      contents.stop()
    } catch {
      // The guest already closed with the abort.
    }
  }

  input.signal?.addEventListener('abort', stopLoad, { once: true })

  try {
    await withStop(loaded(contents, url), input.signal)
  } finally {
    input.signal?.removeEventListener('abort', stopLoad)
  }

  // Script-driven pages keep mutating briefly after load completes.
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
      `A navigation to ${tab.refused} was refused: only http, https and local file pages open here.`,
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

export const click = async (input: {
  sessionId: string
  tab?: string
  ref: string
  button: 'left' | 'right'
}) => {
  const tab = targetOf(input.sessionId, input.tab)
  const contents = contentsOf(tab)

  await requireInteractive(contents, input.ref)

  const { x, y } = await positionOf(contents, input.ref)
  const before = contents.getURL()

  await withBackgroundFocus(tab, contents, () => dispatchClick(contents, x, y, input.button))

  return { tab: tab.id, ...(await afterAction(contents, before)) }
}

export const fill = async (input: {
  sessionId: string
  tab?: string
  ref: string
  value: string
}) => {
  const tab = targetOf(input.sessionId, input.tab)
  const contents = contentsOf(tab)
  const info = await requireInteractive(contents, input.ref)

  if (info.toggle) {
    const { x, y } = await positionOf(contents, input.ref)
    const before = contents.getURL()

    await withBackgroundFocus(tab, contents, () => dispatchClick(contents, x, y, 'left'))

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

  await withBackgroundFocus(tab, contents, async () => {
    const focused = await runInPage<{ ok: boolean }>(contents, focusScript(input.ref, true))

    if (!focused.ok) {
      throw new Error(
        `Ref ${input.ref} could not take the focus: take a snapshot again before acting.`,
      )
    }

    // insertText targets the guest frame directly without requiring OS focus on the <webview>.
    if (input.value) {
      await contents.insertText(input.value)
    } else {
      contents.delete()
    }
  })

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
  const info = await requireElement(contents, input.ref)

  if (!info.file) {
    throw new Error(`Ref ${input.ref} is a ${info.type || info.tag}, not a file input.`)
  }

  if (!existsSync(input.path) || !statSync(input.path).isFile()) {
    throw new Error(`There is no file at ${input.path}.`)
  }

  // Refs live in an isolated world; DOM.setFileInputFiles needs a node handle from the main world.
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

export const typeText = async (input: { sessionId: string; tab?: string; value: string }) => {
  const tab = targetOf(input.sessionId, input.tab)
  const contents = contentsOf(tab)

  await withBackgroundFocus(tab, contents, () => contents.insertText(input.value))

  return { tab: tab.id, typed: input.value }
}

type InputModifier = 'alt' | 'control' | 'meta' | 'shift'
type KeySpec = { keyCode: string; char: boolean }

const namedKeys: Record<string, KeySpec> = {
  enter: { keyCode: 'Return', char: true },
  return: { keyCode: 'Return', char: true },
  tab: { keyCode: 'Tab', char: false },
  escape: { keyCode: 'Escape', char: false },
  esc: { keyCode: 'Escape', char: false },
  backspace: { keyCode: 'Backspace', char: false },
  delete: { keyCode: 'Delete', char: false },
  arrowup: { keyCode: 'Up', char: false },
  up: { keyCode: 'Up', char: false },
  arrowdown: { keyCode: 'Down', char: false },
  down: { keyCode: 'Down', char: false },
  arrowleft: { keyCode: 'Left', char: false },
  left: { keyCode: 'Left', char: false },
  arrowright: { keyCode: 'Right', char: false },
  right: { keyCode: 'Right', char: false },
  home: { keyCode: 'Home', char: false },
  end: { keyCode: 'End', char: false },
  pageup: { keyCode: 'PageUp', char: false },
  pagedown: { keyCode: 'PageDown', char: false },
  space: { keyCode: 'Space', char: true },
}

const parseModifiers = (names: readonly string[]): InputModifier[] => {
  const modifiers: InputModifier[] = []

  for (const name of names) {
    switch (name.toLowerCase()) {
      case 'alt':
        modifiers.push('alt')
        break
      case 'control':
      case 'ctrl':
        modifiers.push('control')
        break
      case 'meta':
      case 'cmd':
      case 'command':
        modifiers.push('meta')
        break
      case 'shift':
        modifiers.push('shift')
        break
    }
  }

  return modifiers
}

const parseKey = (value: string) => {
  const parts = value.split('+').map((part) => part.trim())
  const last = parts.pop() ?? ''
  const modifiers = parseModifiers(parts)
  const named = namedKeys[last.toLowerCase()]
  const hasShortcutModifier = modifiers.some((mod) => mod !== 'shift')

  if (named) {
    return { keyCode: named.keyCode, char: named.char && !hasShortcutModifier, modifiers }
  }

  if (!last) {
    throw new Error('press needs a key: "Enter", "Tab", "ArrowDown", "Control+A".')
  }

  return {
    keyCode: last,
    char: last.length === 1 && !hasShortcutModifier,
    modifiers,
  }
}

export const press = async (input: { sessionId: string; tab?: string; key: string }) => {
  const tab = targetOf(input.sessionId, input.tab)
  const contents = contentsOf(tab)
  const spec = parseKey(input.key)
  const before = contents.getURL()

  await withBackgroundFocus(tab, contents, async () => {
    // sendInputEvent reaches unfocused background guests where CDP Input.dispatchKeyEvent drops keys.
    const modifiers = spec.modifiers.length > 0 ? spec.modifiers : undefined

    contents.sendInputEvent({
      type: 'keyDown',
      keyCode: spec.keyCode,
      ...(modifiers ? { modifiers } : {}),
    })

    if (spec.char) {
      contents.sendInputEvent({
        type: 'char',
        keyCode: spec.keyCode,
        ...(modifiers ? { modifiers } : {}),
      })
    }

    contents.sendInputEvent({
      type: 'keyUp',
      keyCode: spec.keyCode,
      ...(modifiers ? { modifiers } : {}),
    })
  })

  return { tab: tab.id, pressed: input.key, ...(await afterAction(contents, before)) }
}

export const scroll = async (input: {
  sessionId: string
  tab?: string
  deltaY: number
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
    deltaX: 0,
    deltaY: input.deltaY,
    button: 'none',
    buttons: 0,
  })
  await settle(contents, 400)

  return { tab: tab.id, scrolledBy: input.deltaY }
}

const pngOf = async (
  contents: WebContents,
  rect?: { x: number; y: number; width: number; height: number },
) => {
  // stayHidden keeps background and minimized captures from stalling on a visible surface.
  const image = await withTimeout(
    contents.capturePage(rect, { stayHidden: true }),
    screenshotTimeoutMs,
    () => new Error('Timed out capturing the page surface.'),
  )

  if (image.isEmpty()) {
    throw new Error('Captured an empty screenshot: the page may still be rendering.')
  }

  return image.toPNG().toString('base64')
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

  const surfaceWindow = tab.window ?? resolveHost()

  if (!surfaceWindow || !surfaceWindow.isVisible() || surfaceWindow.isMinimized()) {
    throw new Error(
      'Full-page screenshot needs the browser window to be visible (not minimized): omit fullPage for a viewport screenshot, or restore the window.',
    )
  }

  const metrics = await send<{ cssContentSize: { width: number; height: number } }>(
    contents,
    'Page.getLayoutMetrics',
  )
  const wanted = Math.ceil(metrics.cssContentSize.height)
  const height = Math.min(wanted, screenshotMaxHeight)
  const shot = await withTimeout(
    send<{ data: string }>(contents, 'Page.captureScreenshot', {
      format: 'png',
      fromSurface: true,
      captureBeyondViewport: true,
      clip: { x: 0, y: 0, width: Math.ceil(metrics.cssContentSize.width), height, scale: 1 },
    }),
    screenshotTimeoutMs,
    () =>
      new Error('Timed out capturing the full page: try without fullPage or call action "show".'),
  )

  return {
    ...info,
    data: shot.data,
    region: 'page',
    ...(wanted > height ? { truncatedHeight: wanted } : {}),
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

export const startConsole = async (input: { sessionId: string; tab?: string }) => {
  const tab = targetOf(input.sessionId, input.tab)
  const contents = contentsOf(tab)

  tab.console = { ...createConsoleCapture(), enabled: true }
  await send(contents, 'Runtime.enable')

  return { tab: tab.id, capturing: 'console', entries: 0 }
}

export const readConsole = (input: CaptureRead & { errorsOnly?: boolean }) =>
  readConsoleEntries(targetOf(input.sessionId, input.tab), input)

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

  tab.network = { ...createNetworkCapture(), enabled: true }
  await send(contents, 'Network.enable')

  return { tab: tab.id, capturing: 'network', entries: 0 }
}

export const readNetwork = (input: CaptureRead) =>
  readNetworkEntries(targetOf(input.sessionId, input.tab), input)

export const stopNetwork = async (input: { sessionId: string; tab?: string }) => {
  const tab = targetOf(input.sessionId, input.tab)
  const contents = contentsOf(tab)

  tab.network.enabled = false
  tab.network.pending.clear()
  await send(contents, 'Network.disable').catch(() => undefined)

  return { tab: tab.id, capturing: 'network', entries: tab.network.entries.length }
}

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
