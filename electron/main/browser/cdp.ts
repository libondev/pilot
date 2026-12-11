import type { WebContents } from 'electron'
import { messageOf } from '../../../shared/core/guards.js'
import { logError } from '../log.js'
import { browserWorldId, watchScript } from './page-script.js'
import { navigationTimeoutMs, settleTimeoutMs } from './types.js'

export const isHttpUrl = (value: string) => {
  try {
    const url = new URL(value)
    return url.protocol === 'http:' || url.protocol === 'https:'
  } catch {
    return false
  }
}

export const absoluteUrl = (value: string) => {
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

export const attached = (contents: WebContents) => {
  if (contents.debugger.isAttached()) {
    return
  }

  try {
    contents.debugger.attach('1.3')
  } catch (error) {
    throw new Error(
      `The page could not be attached to: ${messageOf(error)}`,
    )
  }
}

export const detachDebugger = (contents: WebContents | null | undefined, context: string) => {
  if (!contents || contents.isDestroyed() || !contents.debugger.isAttached()) {
    return
  }

  try {
    contents.debugger.detach()
  } catch (error) {
    logError('browser', `failed to detach debugger ${context}`, error)
  }
}

export const send = async <T>(
  contents: WebContents,
  method: string,
  params?: Record<string, unknown>,
) => {
  attached(contents)

  return (await contents.debugger.sendCommand(method, params)) as T
}

export const runInPage = async <T>(contents: WebContents, code: string) =>
  (await contents.executeJavaScriptInIsolatedWorld(browserWorldId, [{ code }])) as T

export const withTimeout = async <T>(task: Promise<T>, ms: number, message: string): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined

  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(message)), ms)
    timer.unref()
  })

  // Prevent an unhandled rejection if the underlying task settles after timing out.
  void task.catch(() => undefined)

  try {
    return await Promise.race([task, timeout])
  } finally {
    if (timer) {
      clearTimeout(timer)
    }
  }
}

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

  // The loser of the race still settles, and its rejection must not surface as unhandled.
  void task.catch(() => undefined)
  void stop.catch(() => undefined)

  const raced = Promise.race([task, stop])

  void raced.then(
    () => fail && signal.removeEventListener('abort', fail),
    () => fail && signal.removeEventListener('abort', fail),
  )

  return raced
}

export const sleep = (ms: number, signal?: AbortSignal) =>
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

export const settle = (contents: WebContents, ms: number) =>
  new Promise<void>((resolve) => {
    if (!contents.isLoading()) {
      setTimeout(resolve, 50)

      return
    }

    let timer: ReturnType<typeof setTimeout>

    const done = () => {
      clearTimeout(timer)
      contents.off('did-stop-loading', done)
      resolve()
    }

    timer = setTimeout(done, ms)
    contents.on('did-stop-loading', done)
  })

type Watch = { last: number; mutations: number; url: string }

export const quietUntil = async (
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

export const afterAction = async (contents: WebContents, beforeUrl: string) => {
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

export const loaded = async (contents: WebContents, url: string) => {
  let onFail: (
    event: unknown,
    code: number,
    description: string,
    validatedURL: string,
    isMainFrame: boolean,
  ) => void

  const failure = new Promise<never>((_resolve, reject) => {
    onFail = (_event, code, description, validatedURL, isMainFrame) => {
      // -3 is ERR_ABORTED: a redirect or a cancelled load, not a page that failed to arrive.
      if (!isMainFrame || code === -3) {
        return
      }

      reject(new Error(`Could not load ${validatedURL || url}: ${description} (${code}).`))
    }

    contents.on('did-fail-load', onFail)
  })

  try {
    await withTimeout(
      Promise.race([settle(contents, navigationTimeoutMs), failure]),
      navigationTimeoutMs,
      `Loading ${url} timed out after ${navigationTimeoutMs / 1000} seconds.`,
    )
  } finally {
    contents.off('did-fail-load', onFail!)
  }
}
