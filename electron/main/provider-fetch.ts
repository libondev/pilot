import { logWarn } from './log.js'

/**
 * The fetch every provider request goes through. The SDKs reduce a failed request to one fixed
 * sentence — `Connection error.` is all a network failure looks like by the time a stream reports
 * it — so the only place the underlying reason still exists (DNS, TLS, a reset socket) is here, at
 * the call that failed. Both halves are watched: a request that never connects rejects here, and a
 * stream that dies mid-flight breaks the body the SDK is reading, which never comes back through
 * the fetch call itself.
 *
 * It also owns the timing out. An endpoint that accepts the connection and then says nothing looks
 * exactly like a slow model, and without a timer the reply would wait forever; the two countdowns
 * are here because this is the only place that sees the bytes.
 */

// Five links is deeper than any SDK builds its cause chain
const depthLimit = 5

/**
 * Until the response headers arrive. A minute, because a provider queueing a request behind others
 * is normal and the answer still comes; past this the reply is not worth waiting for either.
 */
const connectTimeoutMs = 60_000

/**
 * Between two chunks of the body. Generous on purpose: a gateway that does not stream holds the
 * whole answer until it is finished, and a slow reply is the one thing this must not cut off.
 */
const idleTimeoutMs = 120_000

type Expiry = 'connect' | 'idle'

/** The timer is the only thing that knows why a request stopped; the SDK only sees an abort. */
const expiryNoteOf = (expiry: Expiry) =>
  expiry === 'connect'
    ? `no answer within ${connectTimeoutMs / 1000}s`
    : `no data for ${idleTimeoutMs / 1000}s`

const expiryMessageOf = (expiry: Expiry) =>
  expiry === 'connect'
    ? `The provider did not answer within ${connectTimeoutMs / 1000}s.`
    : `The provider stopped sending data (nothing for ${idleTimeoutMs / 1000}s).`

/**
 * The network failures of requests still in flight, keyed by their abort signal: the run engine
 * hands the same signal to its stream and reads the failure back with it, so a reason is never
 * attributed to a request that did not produce it. Nothing expires — a settled run's signal turns
 * to garbage and takes its entry along.
 */
const failures = new WeakMap<AbortSignal, { url: string; detail: string }>()

const remember = (signal: AbortSignal | null | undefined, url: string, detail: string) => {
  if (signal) {
    failures.set(signal, { url, detail: detail.replace(/\n/g, ' ← ') })
  }
}

export const lastNetworkFailure = (signal: AbortSignal) => failures.get(signal)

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

const urlOf = (input: Parameters<typeof fetch>[0]): string =>
  typeof input === 'string' ? input : input instanceof URL ? input.href : input.url

// A stop the app itself asked for is not a provider failure: aborting a run and timing a title
// request out both end their streams with one of these names
const isAbort = (error: unknown) =>
  error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError')

/** Logs the countdown's reason, keeps it under the caller's signal, and returns what the SDK sees. */
const timedOut = (signal: AbortSignal | undefined, url: string, expiry: Expiry) => {
  const note = expiryNoteOf(expiry)

  logWarn('provider', `the request to ${url} timed out`, note)
  remember(signal, url, note)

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
 * The response with its body passed through a stream that logs before rethrowing. Everything else
 * about the response is carried over untouched, so an error-status body the SDK wants to read
 * still reads the same.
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
          remember(signal, url, detail)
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
      remember(caller, url, detail)
    }

    throw error
  }

  watchdog.beat()

  // The SDK keeps the sentence but not the address that answered it, and the address is what tells a
  // 404 from a wrong base URL or a route the gateway does not serve. The run's own log line names
  // the provider and model that were asked for.
  if (!response.ok) {
    const status = response.statusText
      ? `${response.status} ${response.statusText}`
      : response.status

    logWarn('provider', `the provider answered ${status} for ${url}`)
  }

  return watchStream(response, url, caller, watchdog)
}
