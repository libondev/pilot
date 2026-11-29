/**
 * Chromium reads the OS proxy setting; curl, git and npm read only the environment. A shell started
 * from the app therefore reaches nothing a proxied machine can reach, while web_fetch on the same
 * network works.
 */

/** Chromium's names for a proxy scheme and the URL scheme curl understands. */
const schemes: Record<string, string> = {
  PROXY: 'http',
  HTTP: 'http',
  HTTPS: 'https',
  SOCKS: 'socks5',
  SOCKS4: 'socks4',
  SOCKS5: 'socks5',
}

/**
 * A proxy is the wrong answer for this machine's own network: a router, a NAS, an intranet host. The
 * CIDR forms need curl 7.86 or newer and are ignored as host names by an older one.
 */
const localHosts = [
  'localhost',
  '127.0.0.1',
  '::1',
  '10.0.0.0/8',
  '172.16.0.0/12',
  '192.168.0.0/16',
  '169.254.0.0/16',
  'fc00::/7',
  'fe80::/10',
  '.local',
].join(',')

/** Variables for the rule Chromium reports, or none when the first rule is DIRECT. */
export const proxyEnvOf = (rules: string): Record<string, string> => {
  const [kind, address] = (rules.split(';')[0] ?? '').trim().split(/\s+/, 2)
  const scheme = kind ? schemes[kind] : undefined

  if (!address || !scheme) {
    return {}
  }

  const proxy = `${scheme}://${address}`

  // One proxy serves every scheme the shell can reach; the upper-case names are what Windows tools read
  return {
    http_proxy: proxy,
    https_proxy: proxy,
    all_proxy: proxy,
    HTTP_PROXY: proxy,
    HTTPS_PROXY: proxy,
    ALL_PROXY: proxy,
    no_proxy: localHosts,
    NO_PROXY: localHosts,
  }
}

/** Where to check that a proxy is listening; null for a URL without a port, which no client accepts. */
export const proxyEndpointOf = (proxy: string): { host: string; port: number } | null => {
  try {
    const url = new URL(proxy)
    const port = Number(url.port)

    if (!Number.isInteger(port) || port <= 0) {
      return null
    }

    // WHATWG keeps the brackets on an IPv6 host, and net.connect does not want them
    return { host: url.hostname.replace(/^\[(.*)\]$/, '$1'), port }
  } catch {
    return null
  }
}
