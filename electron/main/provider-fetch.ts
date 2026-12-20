import type { ChatRetryNotice } from '../../shared/chat/chat.js'
import type { ProviderFailure } from '../../shared/providers/provider-failure.js'
import { AppError } from '../../shared/core/app-error.js'
import { isRecord } from '../../shared/core/guards.js'
import { providerMaxAttempts } from '../../shared/providers/model-runtime.js'
import { logWarn } from './log.js'

/**
 * The SDKs reduce a failed request to one fixed sentence — `Connection error.` is all a network failure
 * looks like — so the underlying reason (DNS, TLS, a reset socket) only exists here: a request that
 * never connects rejects here, a stream that dies mid-flight breaks the body the SDK is reading. Timing
 * out lives here too: an endpoint that says nothing after connecting looks exactly like a slow model.
 */

// Five links is deeper than any SDK builds its cause chain
const depthLimit = 5

/** Until the response headers arrive: a provider queueing a request behind others is normal. */
const connectTimeoutMs = 60_000

/**
 * Generous on purpose: a gateway that does not stream holds the whole answer, and a slow reply is the
 * one thing this must not cut off.
 */
const idleTimeoutMs = 120_000

type Expiry = 'connect' | 'idle'

/** The timer is the only thing that knows why a request stopped; the SDK only sees an abort. */
const expiryNoteOf = (expiry: Expiry) =>
  expiry === 'connect'
    ? `no answer within ${connectTimeoutMs / 1000}s`
    : `no data for ${idleTimeoutMs / 1000}s`

const expiryMessageOf = (expiry: Expiry) =>
  new AppError(expiry === 'connect' ? 'provider.timeout' : 'provider.stopped', {
    seconds: (expiry === 'connect' ? connectTimeoutMs : idleTimeoutMs) / 1000,
  }).message

/** An error body is a sentence, not a document; a gateway answering with a page is not worth reading. */
const maxErrorBodyBytes = 16 * 1024

/** A stalled error body must not hold the failure back; the SDK would see the same stream. */
const errorBodyTimeoutMs = 3_000

/**
 * Keyed by abort signal: the run engine hands the same signal to its stream and reads the failure back
 * with it, so a reason is never attributed to another request. Nothing expires — a settled run's signal
 * turns to garbage and takes its entry along.
 */
const failures = new WeakMap<AbortSignal, ProviderFailure>()

const remember = (signal: AbortSignal | null | undefined, failure: ProviderFailure) => {
  if (signal) {
    failures.set(signal, {
      ...failure,
      ...(failure.detail ? { detail: failure.detail.replace(/\n/g, ' ← ') } : {}),
    })
  }
}

export const lastProviderFailure = (signal: AbortSignal) => failures.get(signal)

/** Every try crosses this wrapper, so a second try on the signal is the SDK sending again. */
const attemptCounts = new WeakMap<AbortSignal, number>()
const attemptListeners = new WeakMap<AbortSignal, (retrying: ChatRetryNotice | undefined) => void>()

/** `undefined` reports that the request got an answer, so nothing is being retried any more. */
export const watchProviderAttempts = (
  signal: AbortSignal,
  listener: (retrying: ChatRetryNotice | undefined) => void,
) => {
  attemptListeners.set(signal, listener)
}

/** Counts this try, and names it to the page once it is no longer the first. */
const reportAttempt = (signal: AbortSignal | undefined) => {
  if (!signal) {
    return 1
  }

  const attempt = (attemptCounts.get(signal) ?? 0) + 1

  attemptCounts.set(signal, attempt)

  if (attempt > 1) {
    attemptListeners.get(signal)?.({ attempt, attempts: providerMaxAttempts })
  }

  return attempt
}

/** An answer arrived, so the count starts over and the page stops showing a retry. */
const settleAttempt = (signal: AbortSignal | undefined) => {
  const attempt = signal ? attemptCounts.get(signal) : undefined

  if (!signal || attempt === undefined) {
    return
  }

  attemptCounts.delete(signal)

  // A first try that answered was never a retry, so the page has nothing to clear
  if (attempt > 1) {
    attemptListeners.get(signal)?.(undefined)
  }
}

/**
 * A failing response's own sentence, read from a clone so the SDK still gets the body it expects. The
 * status alone cannot say why; the body is where the provider explains it.
 */
const errorDetailOf = async (
  response: Response,
  signal: AbortSignal | undefined,
): Promise<string | undefined> => {
  let text: string

  try {
    text = await readErrorBody(response, signal)
  } catch {
    return undefined
  }

  if (!text.trim()) {
    return undefined
  }

  try {
    const parsed: unknown = JSON.parse(text)

    if (!isRecord(parsed)) {
      return text.trim()
    }

    const error = isRecord(parsed.error) ? parsed.error : parsed
    const message =
      typeof error.message === 'string'
        ? error.message
        : typeof parsed.error === 'string'
          ? parsed.error
          : ''

    return message.trim() || undefined
  } catch {
    return text.replace(/\s+/g, ' ').trim().slice(0, 300) || undefined
  }
}

const readErrorBody = async (
  response: Response,
  signal: AbortSignal | undefined,
): Promise<string> => {
  const body = response.clone().body

  if (!body) {
    return ''
  }

  const reader = body.getReader()
  const parts: Uint8Array[] = []
  let size = 0
  const limit = signal
    ? AbortSignal.any([signal, AbortSignal.timeout(errorBodyTimeoutMs)])
    : AbortSignal.timeout(errorBodyTimeoutMs)
  const expired = new Promise<null>((resolve) => {
    if (limit.aborted) {
      resolve(null)

      return
    }

    limit.addEventListener('abort', () => resolve(null), { once: true })
  })

  try {
    while (size < maxErrorBodyBytes) {
      const chunk = await Promise.race([reader.read().catch(() => null), expired])

      if (!chunk || chunk.done) {
        break
      }

      parts.push(chunk.value)
      size += chunk.value.byteLength
    }
  } finally {
    // Canceling one branch of the cloned body's tee never settles while the SDK still holds the
    // other branch, so the race above is what bounds this read.
    void reader.cancel().catch(() => undefined)
  }

  return Buffer.concat(parts).subarray(0, maxErrorBodyBytes).toString('utf8')
}

/** One line per link of the cause chain, outermost first, so the log reads top-down. */
const detailOf = (error: unknown): string => {
  const chain: string[] = []
  let current: unknown = error

  while (current instanceof Error && chain.length < depthLimit) {
    chain.push(`${current.name}: ${current.message}`)
    current = (current as Error & { cause?: unknown }).cause
  }

  return chain.length ? chain.join('\n') : String(error)
}

const urlOf = (input: Parameters<typeof fetch>[0]): string => {
  if (typeof input === 'string') {
    return input
  }

  if (input instanceof URL) {
    return input.href
  }

  return input.url
}

// A stop the app itself asked for is not a provider failure: run aborts and title timeouts both end
// their streams with one of these names
const isAbort = (error: unknown) =>
  error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError')

/** Logs the countdown's reason, keeps it under the caller's signal, and returns what the SDK sees. */
const timedOut = (signal: AbortSignal | undefined, url: string, expiry: Expiry) => {
  const note = expiryNoteOf(expiry)

  logWarn('provider', `the request to ${url} timed out`, note)
  remember(signal, { url, detail: note })

  return new Error(expiryMessageOf(expiry))
}

type Watchdog = {
  /** Until the response headers arrive. */
  connect: () => void
  /** Restarts the body countdown; every chunk that arrives proves the connection is alive. */
  beat: () => void
  /** Nothing more will arrive: stop the clock. */
  stop: () => void
  /** What the timer fired for, when it fired. */
  expiry: () => Expiry | undefined
}

const createWatchdog = (abort: () => void): Watchdog => {
  let timer: ReturnType<typeof setTimeout> | undefined
  let expiry: Expiry | undefined

  const stop = () => {
    if (timer !== undefined) {
      clearTimeout(timer)
      timer = undefined
    }
  }

  const arm = (kind: Expiry, ms: number) => {
    stop()

    timer = setTimeout(() => {
      expiry = kind
      timer = undefined
      abort()
    }, ms)
  }

  return {
    connect: () => arm('connect', connectTimeoutMs),
    beat: () => arm('idle', idleTimeoutMs),
    stop,
    expiry: () => expiry,
  }
}

/**
 * The body passed through a stream that logs before rethrowing; everything else is carried over, so an
 * error-status body the SDK wants to read still reads the same.
 */
const watchStream = (
  response: Response,
  url: string,
  signal: AbortSignal | undefined,
  watchdog: Watchdog,
): Response => {
  const body = response.body

  if (!body) {
    watchdog.stop()

    return response
  }

  const reader = body.getReader()
  const watched = new ReadableStream<Uint8Array>({
    async pull(controller) {
      let chunk: ReadableStreamReadResult<Uint8Array>

      try {
        chunk = await reader.read()
      } catch (error) {
        watchdog.stop()

        const expired = watchdog.expiry()

        // A stop the user asked for wins over a countdown that happened to expire alongside it
        if (expired && !signal?.aborted) {
          controller.error(timedOut(signal, url, expired))
          return
        }

        if (!isAbort(error)) {
          const detail = detailOf(error)
          logWarn('provider', `the response stream from ${url} broke mid-flight`, detail)
          remember(signal, { url, detail })
        }

        controller.error(error)
        return
      }

      if (chunk.done) {
        watchdog.stop()
        controller.close()
        return
      }

      watchdog.beat()
      controller.enqueue(chunk.value)
    },
    cancel(reason) {
      watchdog.stop()

      return body.cancel(reason)
    },
  })

  return new Response(watched, {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
  })
}

export const providerFetch: typeof fetch = async (input, init) => {
  const url = urlOf(input)
  const caller = init?.signal ?? undefined
  const attempt = reportAttempt(caller)
  const stop = new AbortController()
  const watchdog = createWatchdog(() => stop.abort())
  // The caller's stop and the watchdog's, whichever comes first. Keeping them apart is what lets a
  // timeout report a failure instead of looking like the user pressed stop.
  const signal = caller ? AbortSignal.any([caller, stop.signal]) : stop.signal

  watchdog.connect()

  let response: Response

  try {
    response = await fetch(input, { ...init, signal })
  } catch (error) {
    watchdog.stop()

    const expired = watchdog.expiry()

    if (expired && !caller?.aborted) {
      throw timedOut(caller, url, expired)
    }

    if (!isAbort(error)) {
      const detail = detailOf(error)
      logWarn('provider', `the request to ${url} never connected`, detail)
      remember(caller, { url, detail })
    }

    // The count stays as it is: a failed try is what makes the next one a retry, and the page hears
    // nothing more until that retry starts
    throw error
  }

  watchdog.beat()

  // Headers are an answer, whatever the status: a retry, when one comes, is the SDK's next call
  if (response.ok) {
    settleAttempt(caller)

    if (attempt > 1) {
      logWarn('provider', `the request to ${url} was answered on attempt ${attempt}`)
    }
  }

  // The SDK keeps the sentence but not the address that answered it, and the address is what tells a
  // 404 from a wrong base URL or a route the gateway does not serve. The run's own log line names
  // the provider and model that were asked for.
  if (!response.ok) {
    const status = response.statusText
      ? `${response.status} ${response.statusText}`
      : response.status

    // The status says a request failed; the body says why. Reading a clone leaves the original to the
    // SDK.
    const detail = await errorDetailOf(response, caller)

    logWarn('provider', `the provider answered ${status} for ${url}`, detail)

    if (caller?.aborted) {
      void response.body?.cancel().catch(() => undefined)
      caller.throwIfAborted()
    }

    remember(caller, {
      url,
      status: response.status,
      ...(response.statusText ? { statusText: response.statusText } : {}),
      ...(detail ? { detail } : {}),
    })
  }

  return watchStream(response, url, caller, watchdog)
}
