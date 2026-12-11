import type { PageContent } from '../fetch/types.js'
import { session } from 'electron'
import { lookup } from 'node:dns/promises'
import { isIP } from 'node:net'
import * as z from 'zod'
import { messageOf } from '../../../shared/core/guards.js'
import { truncateText } from '../../../shared/core/text.js'
import { isWebFetchService } from '../../../shared/tools/web-fetch.js'
import { fetchProviderOf, remoteFetch } from '../fetch/index.js'
import { defineTool, textResult } from './define.js'

/**
 * Fetch a URL as text, in the main process.
 *
 * Chromium's stack is what makes the system proxy and the OS certificate store work, and the session
 * partition keeps fetched sites away from the app's own cookies. Of the local addresses only loopback
 * is reachable: a router on the LAN is not.
 *
 * Readability picks the article out of a page and Turndown turns it into Markdown. A service chosen in
 * Settings → Tools → Web fetch moves the request there instead, for a page that refuses this machine.
 */

const requestTimeoutMs = 15_000
const maxBodyBytes = 2 * 1024 * 1024
const defaultMaxChars = 20_000
const maxCharsLimit = 100_000
const lookupTimeoutMs = 3_000

// A bare Node/Electron agent string is refused by a lot of sites, often as a Cloudflare challenge
const userAgent =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
const acceptHeader =
  'text/html,application/xhtml+xml,application/xml;q=0.9,text/plain;q=0.8,*/*;q=0.5'

let fetchSession: ReturnType<typeof session.fromPartition> | undefined

const netSession = () => {
  if (!fetchSession) {
    fetchSession = session.fromPartition('web-fetch', { cache: false })
    fetchSession.setUserAgent(userAgent, 'en-US,en;q=0.9')
  }

  return fetchSession
}

/** The head the built-in path writes, with the service named so the answer says who read the page. */
const remoteResultOf = (provider: string, url: string, page: PageContent, maxChars: number) => {
  const head = [
    `URL: ${url}`,
    page.title ? `Title: ${page.title}` : '',
    `Fetched with: ${provider}`,
  ]
    .filter(Boolean)
    .join('\n')

  if (!page.text) {
    return `${head}\n\nThe page returned no readable text. It may need JavaScript or a login, or the service may have been given a page it could not parse.`
  }

  const note =
    page.text.length > maxChars
      ? `\n\n[Text truncated at ${maxChars} characters. Call web_fetch again with a larger maxChars to read more.]`
      : ''

  return `${head}\n\n${truncateText(page.text, maxChars)}${note}`
}

const withTimeout = async <T>(promise: Promise<T>, ms: number): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined

  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error('timeout')), ms)
      }),
    ])
  } finally {
    clearTimeout(timer)
  }
}

/** Loopback is a dev server; the rest of the local ranges are somebody's device or a metadata API. */
const allowedV4 = (address: string) => {
  const [a, b] = address.split('.').map(Number)

  if (a === 127) {
    return true
  }

  return !(
    a === 0 ||
    a === 10 ||
    a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168)
  )
}

const allowedV6 = (address: string) => {
  const lower = address.toLowerCase()

  if (lower === '::1') {
    return true
  }

  if (lower.startsWith('::ffff:')) {
    const mapped = lower.slice('::ffff:'.length)

    return isIP(mapped) === 4 ? allowedV4(mapped) : false
  }

  return !(lower === '::' || /^f[cd]/.test(lower) || /^fe[89ab]/.test(lower))
}

const allowedAddress = (address: string) => {
  const version = isIP(address)

  if (version === 6) {
    return allowedV6(address)
  }

  if (version === 4) {
    return allowedV4(address)
  }

  return false
}

const privateMessage = (host: string) =>
  `Refusing to fetch "${host}": it is on a private network. web_fetch reaches the public web and localhost only.`

const loopbackName = (host: string) => host === 'localhost' || host.endsWith('.localhost')

const localName = (host: string) =>
  host.endsWith('.local') ||
  host.endsWith('.internal') ||
  host.endsWith('.lan') ||
  host.endsWith('.home.arpa')

/** Null when the host may be fetched, otherwise the sentence the model gets instead. */
const unreachableHost = async (url: URL): Promise<string | null> => {
  const host = url.hostname
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .replace(/\.$/, '')

  if (loopbackName(host)) {
    return null
  }

  if (localName(host)) {
    return privateMessage(host)
  }

  if (isIP(host)) {
    return allowedAddress(host) ? null : privateMessage(host)
  }

  // A public name can point at a private address — services like sslip.io turn that into a URL you
  // can write by hand. A failed lookup is left to the request: behind a proxy it may be the only
  // resolver that can answer.
  try {
    const addresses = await withTimeout(
      lookup(host, { all: true, verbatim: true }),
      lookupTimeoutMs,
    )

    return addresses.every((entry) => allowedAddress(entry.address)) ? null : privateMessage(host)
  } catch {
    return null
  }
}

const parseTarget = (raw: string): { url: URL } | { error: string } => {
  const text = raw.trim()

  if (!text) {
    return { error: 'Pass a URL to fetch, for example https://example.com.' }
  }

  if (/^(file|ftp|ftps|data|javascript|mailto|about|chrome|blob):/i.test(text)) {
    return { error: 'Only http and https URLs can be fetched.' }
  }

  // A dev server is normally http, everything else https; a scheme the model already wrote wins
  const scheme = /^(localhost|127\.|\[::1\])/i.test(text) ? 'http' : 'https'
  const withScheme = text.startsWith('//') ? `${scheme}:${text}` : `${scheme}://${text}`
  const normalized = /^https?:\/\//i.test(text) ? text : withScheme

  let url: URL

  try {
    url = new URL(normalized)
  } catch {
    return { error: `The URL is not valid: "${text}".` }
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return { error: 'Only http and https URLs can be fetched.' }
  }

  if (url.username || url.password) {
    return { error: 'A URL with a username or password cannot be fetched.' }
  }

  return { url }
}

const requestError = (error: unknown) => {
  const name = error instanceof Error ? error.name : ''

  if (name === 'TimeoutError') {
    return `The request took longer than ${requestTimeoutMs / 1000} seconds.`
  }

  if (name === 'AbortError') {
    return 'The fetch was cancelled.'
  }

  return `The request failed: ${messageOf(error)}`
}

const discard = (response: Response) => {
  void response.body?.cancel().catch(() => undefined)
}

const readBody = async (response: Response, limit: number) => {
  const reader = response.body?.getReader()

  if (!reader) {
    return { bytes: new Uint8Array(), truncated: false }
  }

  const chunks: Uint8Array[] = []
  let size = 0
  let truncated = false

  for (;;) {
    const { done, value } = await reader.read()

    if (done) {
      break
    }

    if (!value?.byteLength) {
      continue
    }

    const room = limit - size

    if (value.byteLength > room) {
      chunks.push(value.subarray(0, room))
      size = limit
      truncated = true
      await reader.cancel()
      break
    }

    chunks.push(value)
    size += value.byteLength
  }

  const bytes = new Uint8Array(size)
  let offset = 0

  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }

  return { bytes, truncated }
}

const charsetOf = (contentType: string, bytes: Uint8Array) => {
  const fromHeader = /charset\s*=\s*["']?([\w-]+)/i.exec(contentType)?.[1]

  if (fromHeader) {
    return fromHeader
  }

  // Chinese sites often declare the encoding in the document head and nowhere else
  const head = new TextDecoder('latin1').decode(bytes.subarray(0, 4096))

  return /<meta[^>]+charset\s*=\s*["']?([\w-]+)/i.exec(head)?.[1]
}

const decode = (bytes: Uint8Array, charset: string | undefined) => {
  try {
    return new TextDecoder(charset ?? 'utf-8').decode(bytes)
  } catch {
    return new TextDecoder('utf-8').decode(bytes)
  }
}

const escapeAttribute = (value: string) => value.replaceAll('&', '&amp;').replaceAll('"', '&quot;')

/**
 * Readability resolves a relative link against `document.baseURI`, which linkedom only knows when
 * the page carries a `<base>`. The final URL is that base; one already in the page is made absolute.
 */
const withAbsoluteBase = (html: string, url: string) => {
  const existing = /<base\b[^>]*\bhref\s*=\s*["']?([^"'\s>]+)/i.exec(html)
  let absolute = url

  if (existing) {
    try {
      absolute = new URL(existing[1], url).href
    } catch {
      // A malformed base is not worth failing the page for
    }
  }

  const tag = `<base href="${escapeAttribute(absolute)}">`

  if (existing) {
    return html.replace(/<base\b[^>]*>/i, tag)
  }

  return /<head\b[^>]*>/i.test(html)
    ? html.replace(/<head\b[^>]*>/i, (head) => `${head}${tag}`)
    : `${tag}${html}`
}

const discardedTags = new Set([
  'script',
  'style',
  'noscript',
  'template',
  'svg',
  'canvas',
  'iframe',
  'form',
  'button',
  'nav',
  'aside',
  'footer',
  'img',
  'picture',
  'video',
  'audio',
])

type HtmlPipeline = {
  parseHTML: typeof import('linkedom').parseHTML
  Readability: typeof import('@mozilla/readability').Readability
  converter: import('turndown')
}

let htmlPipelinePromise: Promise<HtmlPipeline> | undefined

/** Defers loading linkedom, Readability, and Turndown until web_fetch actually parses HTML. */
const loadHtmlPipeline = (): Promise<HtmlPipeline> => {
  htmlPipelinePromise ??= Promise.all([
    import('linkedom'),
    import('@mozilla/readability'),
    import('turndown'),
  ]).then(([linkedom, readability, turndownMod]) => {
    const TurndownService = turndownMod.default
    const converter = new TurndownService({
      headingStyle: 'atx',
      codeBlockStyle: 'fenced',
      bulletListMarker: '-',
    }).remove((node) => discardedTags.has(node.nodeName.toLowerCase()))

    converter.addRule('table', {
      filter: 'table',
      replacement: (_content, table) => {
        const rows = Array.from(table.querySelectorAll('tr')).map((row) =>
          Array.from(row.querySelectorAll('th, td')).map((cell) =>
            (cell.textContent ?? '').replace(/\s+/g, ' ').trim().replaceAll('|', '\\|'),
          ),
        )

        if (!rows.length) {
          return ''
        }

        const width = Math.max(...rows.map((row) => row.length))
        const line = (cells: string[]) =>
          `| ${Array.from({ length: width }, (_, index) => cells[index] ?? '').join(' | ')} |`
        const divider = `| ${Array.from({ length: width }, () => '---').join(' | ')} |`

        return `\n\n${[line(rows[0]), divider, ...rows.slice(1).map(line)].join('\n')}\n\n`
      },
    })

    return {
      parseHTML: linkedom.parseHTML,
      Readability: readability.Readability,
      converter,
    }
  })

  return htmlPipelinePromise
}

const readableHtml = async (html: string, url: string) => {
  try {
    const { parseHTML, Readability, converter } = await loadHtmlPipeline()
    const { document } = parseHTML(withAbsoluteBase(html, url))
    // Readability mutates the document it is given, so the fallback is read before it runs
    const pageTitle = document.title
    const fallbackHtml = document.body?.innerHTML ?? ''
    const fallbackText = document.body?.textContent ?? ''
    const article = new Readability(document, { charThreshold: 0 }).parse()
    const markdown = converter.turndown(article?.content || fallbackHtml)

    return {
      title: (article?.title || pageTitle || '').replace(/\s+/g, ' ').trim().slice(0, 300),
      text: markdown.trim() || article?.textContent?.trim() || fallbackText.trim(),
    }
  } catch {
    return { title: '', text: '' }
  }
}

export const webFetchName = 'web_fetch'

export const webFetchModule = defineTool({
  name: webFetchName,
  label: 'Fetch a web page',
  description: [
    'Download a web page and return its readable content as Markdown.',
    'Use it when the user pastes a URL or asks what a page says, instead of guessing or asking them to copy the content, and cite the URL you read.',
    'Returns the final URL, the title and the text, cut at maxChars. Pages that need JavaScript or a login, PDFs and images come back with a note instead.',
    'Only http and https are reachable: public sites and localhost work, private network addresses are refused.',
  ].join(' '),
  group: 'web',
  schema: z.object({
    url: z
      .string()
      .min(1)
      .describe(
        'Absolute http(s) URL to read. A bare host is treated as https, localhost as http.',
      ),
    maxChars: z
      .number()
      .int()
      .positive()
      .max(maxCharsLimit)
      .optional()
      .describe(`How much text to return (default: ${defaultMaxChars}, max: ${maxCharsLimit}).`),
  }),
  execute: async (params, _host, { signal }) => {
    const target = parseTarget(params.url)

    if ('error' in target) {
      return textResult(target.error, true)
    }

    const refused = await unreachableHost(target.url)

    if (refused) {
      return textResult(refused, true)
    }

    // A service reads the page on its own network, which is what it is selected for: a site that
    // refuses this machine is often reachable from there
    const provider = fetchProviderOf()

    if (isWebFetchService(provider)) {
      const maxChars = params.maxChars ?? defaultMaxChars

      try {
        const page = await remoteFetch({ provider, url: target.url.href, maxChars, signal })

        return textResult(remoteResultOf(provider, target.url.href, page, maxChars))
      } catch (error) {
        return textResult(`Web fetch through ${provider} failed: ${messageOf(error)}`, true)
      }
    }

    const signals = [AbortSignal.timeout(requestTimeoutMs)]

    if (signal) {
      signals.push(signal)
    }

    let response: Response

    try {
      response = await netSession().fetch(target.url.href, {
        redirect: 'follow',
        signal: AbortSignal.any(signals),
        headers: { accept: acceptHeader },
      })
    } catch (error) {
      return textResult(requestError(error), true)
    }

    const finalUrl = response.url || target.url.href
    const finalTarget = parseTarget(finalUrl)

    // The request of a redirect has already gone out; these checks only keep its content from
    // coming back
    if ('error' in finalTarget) {
      discard(response)

      return textResult('The site redirected to a URL that cannot be fetched.', true)
    }

    const blocked = await unreachableHost(finalTarget.url)

    if (blocked) {
      discard(response)

      return textResult(blocked, true)
    }

    if (!response.ok) {
      discard(response)

      const status = `${response.status}${response.statusText ? ` ${response.statusText}` : ''}`

      return textResult(`The site returned HTTP ${status} for ${finalUrl}.`, true)
    }

    const contentType = response.headers.get('content-type') ?? ''
    const mime = contentType.split(';')[0].trim().toLowerCase()

    let body: { bytes: Uint8Array; truncated: boolean }

    try {
      body = await readBody(response, maxBodyBytes)
    } catch (error) {
      return textResult(requestError(error), true)
    }

    const charset = charsetOf(contentType, body.bytes)
    const decoded = decode(body.bytes, charset)
    const html =
      mime === 'text/html' ||
      mime === 'application/xhtml+xml' ||
      (!mime && /^<(!doctype|html)/i.test(decoded.trimStart()))
    const text =
      html ||
      mime.startsWith('text/') ||
      mime === 'application/json' ||
      mime.endsWith('+json') ||
      mime === 'application/xml' ||
      mime.endsWith('+xml') ||
      (!mime && !body.bytes.subarray(0, 512).includes(0))

    if (!text) {
      return textResult(
        `The response is ${mime || 'binary data'}, which web_fetch cannot read. It returns text and HTML only.`,
        true,
      )
    }

    const extracted = html ? await readableHtml(decoded, finalUrl) : { title: '', text: decoded }
    const head = [
      `URL: ${finalUrl}`,
      extracted.title ? `Title: ${extracted.title}` : '',
      `Content-Type: ${mime || 'unknown'}${charset ? `; charset=${charset}` : ''}`,
      body.truncated ? `[Response cut at ${maxBodyBytes / (1024 * 1024)} MB.]` : '',
    ]
      .filter(Boolean)
      .join('\n')

    if (!extracted.text) {
      return textResult(
        `${head}\n\nThe page returned no readable text. It may need JavaScript or a login, which web_fetch cannot handle.`,
      )
    }

    const maxChars = params.maxChars ?? defaultMaxChars
    const cut = extracted.text.length > maxChars
    const note = cut
      ? `\n\n[Text truncated at ${maxChars} characters. Call web_fetch again with a larger maxChars to read more.]`
      : ''

    return textResult(`${head}\n\n${truncateText(extracted.text, maxChars)}${note}`)
  },
})
