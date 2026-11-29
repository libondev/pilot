import { session } from 'electron'
import { connect } from 'node:net'
import { proxyEndpointOf, proxyEnvOf } from '../../../shared/net/proxy.js'

/**
 * The shell inherits the environment Pilot was started with, which is not where the browser's proxy
 * lives: a menu- or desktop-started app never sees the `HTTPS_PROXY` a terminal exports, so curl and
 * git fail while web_fetch on the same machine works. Chromium's own answer is copied into the shell.
 */

/** Re-resolved this often: a proxy started after the app is picked up without a restart. */
const ttlMs = 30_000

/** Two unrelated hosts, because a PAC answer can differ per host and only a common one is safe to apply. */
const probes = ['https://github.com', 'https://example.com']

const connectTimeoutMs = 800

let cached: Record<string, string> = {}
let resolvedAt = 0
let pending: Promise<void> | undefined

/**
 * A rule can outlive the program that wrote it: an uninstalled client leaves the Windows setting
 * behind, and Chromium then falls back for the page while a proxied shell has no fallback at all.
 */
const listening = (proxy: string | undefined) => {
  const endpoint = proxy ? proxyEndpointOf(proxy) : null

  if (!endpoint) {
    return Promise.resolve(false)
  }

  return new Promise<boolean>((resolve) => {
    const socket = connect(endpoint)
    const settle = (ok: boolean) => {
      socket.destroy()
      resolve(ok)
    }

    socket.setTimeout(connectTimeoutMs, () => settle(false))
    socket.once('connect', () => settle(true))
    socket.once('error', () => settle(false))
  })
}

const resolve = async () => {
  try {
    const rules = await Promise.all(probes.map((url) => session.defaultSession.resolveProxy(url)))
    const vars = rules.every((rule) => rule === rules[0]) && rules[0] ? proxyEnvOf(rules[0]) : {}

    cached = (await listening(vars.https_proxy)) ? vars : {}
    resolvedAt = Date.now()
  } catch {
    // The last rule stands and the next call asks again
  }
}

const refresh = () => {
  pending ??= resolve().finally(() => {
    pending = undefined
  })

  return pending
}

/** Runs once the app is ready, so the first bash call already has the rule. */
export const warmProxyEnv = () => {
  void refresh()
}

/** The variables to add; synchronous because the spawn hook that builds the environment cannot await. */
const proxyShellEnv = (): Record<string, string> => {
  if (Date.now() - resolvedAt > ttlMs) {
    void refresh()
  }

  return cached
}

/** Adds only what the environment does not define: an explicit export or hook variable wins. */
export const withSystemProxy = (env: NodeJS.ProcessEnv): NodeJS.ProcessEnv => {
  const vars = proxyShellEnv()
  const taken = new Set(Object.keys(env).map((key) => key.toLowerCase()))

  return {
    ...env,
    ...Object.fromEntries(Object.entries(vars).filter(([key]) => !taken.has(key.toLowerCase()))),
  }
}
