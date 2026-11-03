import { logWarn } from './log.js'

/**
 * The fetch every provider request goes through. The SDKs reduce a failed request to one fixed
 * sentence — `Connection error.` is all a network failure looks like by the time a stream reports
 * it — so the only place the underlying reason still exists (DNS, TLS, a reset socket) is here, at
 * the call that failed. Both halves are watched: a request that never connects rejects here, and a
 * stream that dies mid-flight breaks the body the SDK is reading, which never comes back through
 * the fetch call itself.
 */

// Five links is deeper than any SDK builds its cause chain
const depthLimit = 5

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

/**
 * The response with its body passed through a stream that logs before rethrowing. Everything else
 * about the response is carried over untouched, so an error-status body the SDK wants to read
 * still reads the same.
 */
const watchStream = (
  response: Response,
  url: string,
  signal: AbortSignal | null | undefined,
): Response => {
  const body = response.body

  if (!body) {
    return response
  }

  const reader = body.getReader()
  const watched = new ReadableStream<Uint8Array>({
    async pull(controller) {
      let chunk: ReadableStreamReadResult<Uint8Array>

      try {
        chunk = await reader.read()
      } catch (error) {
        if (!isAbort(error)) {
          const detail = detailOf(error)
          logWarn('provider', `the response stream from ${url} broke mid-flight`, detail)
          remember(signal, url, detail)
        }

        controller.error(error)
        return
      }

      if (chunk.done) {
        controller.close()
        return
      }

      controller.enqueue(chunk.value)
    },
    cancel(reason) {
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
  let response: Response

  try {
    response = await fetch(input, init)
  } catch (error) {
    if (!isAbort(error)) {
      const detail = detailOf(error)
      logWarn('provider', `the request to ${url} never connected`, detail)
      remember(init?.signal, url, detail)
    }

    throw error
  }

  return watchStream(response, url, init?.signal)
}
