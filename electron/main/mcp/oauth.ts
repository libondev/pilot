import type { AuthProvider } from '@earendil-works/pi-mcp'
import type {
  McpOAuthState,
  McpOAuthStateStore,
  OAuthClientMetadata,
} from '@earendil-works/pi-mcp/oauth'
import {
  adaptOAuthProvider,
  authorizeMcp,
  McpOAuthAuthorizationRequiredError,
  McpOAuthProvider,
  OAuthCallbackServer,
} from '@earendil-works/pi-mcp/oauth'
import { shell } from 'electron'
import { CredentialError } from '../../../shared/credentials/credential-store.js'
import { mcpOAuthCredentialId } from '../../../shared/mcp/mcp-schema.js'
import { credentialStore } from '../credentials.js'

/**
 * OAuth for remote servers, now on pi's toolkit: discovery, dynamic registration, PKCE, the code
 * exchange and the refresh are `@earendil-works/pi-mcp/oauth`; what is left here is storage in our
 * encrypted credentials, the browser hand-off and the silent-vs-interactive split.
 *
 * State lives in secrets.json under one entry per server, encrypted the same way as an API key. It
 * never reaches the renderer; the settings page only learns that a server needs authorization.
 */

/** Thrown by the silent provider: the flow needs a browser, and no browser is opened unattended. */
export class NeedsAuthorizationError extends Error {
  constructor() {
    super('This MCP server needs authorization.')
    this.name = 'NeedsAuthorizationError'
  }
}

const readState = (serverId: string): McpOAuthState | undefined => {
  let raw: string

  try {
    raw = credentialStore.get(mcpOAuthCredentialId(serverId))
  } catch (error) {
    // No entry yet is the normal first-run state, not a failure
    if (error instanceof CredentialError && error.code === 'missing') {
      return undefined
    }

    throw error
  }

  try {
    return JSON.parse(raw) as McpOAuthState
  } catch {
    // An entry that no longer parses is treated as absent: the user authorizes again
    return undefined
  }
}

const storeOf = (serverId: string): McpOAuthStateStore => ({
  load: () => readState(serverId),
  save: (state) => {
    credentialStore.set(mcpOAuthCredentialId(serverId), JSON.stringify(state))
  },
})

const clientMetadataOf = (redirectUrl: string): OAuthClientMetadata => ({
  client_name: 'Pilot',
  redirect_uris: [redirectUrl],
  grant_types: ['authorization_code', 'refresh_token'],
  response_types: ['code'],
  token_endpoint_auth_method: 'none',
})

const providerOf = (
  serverId: string,
  serverUrl: string,
  redirectUrl: string,
  onRedirect: (url: URL) => void,
) =>
  new McpOAuthProvider({
    serverUrl,
    redirectUrl,
    clientMetadata: clientMetadataOf(redirectUrl),
    store: storeOf(serverId),
    onRedirect,
  })

/**
 * The provider used while connecting: it may refresh an existing token, but it never opens a
 * browser, because a connect happens at startup and in the background. A 401 with nothing to
 * refresh ends as `NeedsAuthorizationError`, which the manager turns into the needs-auth state.
 */
export const silentProvider = (serverId: string, serverUrl: string): AuthProvider =>
  adaptOAuthProvider(
    providerOf(serverId, serverUrl, 'http://127.0.0.1/oauth/callback', () => {
      throw new NeedsAuthorizationError()
    }),
  )

/** How long the authorize button waits for the browser to come back. */
const callbackTimeoutMs = 5 * 60_000

const completionPage = (page: { ok: boolean; message?: string }) =>
  `<!doctype html><meta charset="utf-8"><title>Pilot</title><body style="font-family:system-ui;padding:2rem">${
    page.ok
      ? 'Authorization complete. You can close this window and return to Pilot.'
      : `Authorization failed. Return to Pilot to see why.${page.message ? ` (${page.message})` : ''}`
  }</body>`

/**
 * The interactive flow behind the authorize button: register if needed, show the browser, take the
 * code from pi's loopback callback server, exchange it, and store the tokens for the next
 * connection. A stored refresh token that still works signs in without the browser at all.
 */
export const authorizeServer = async (serverId: string, serverUrl: string) => {
  const registered = (
    readState(serverId)?.clientInformation as { redirect_uris?: readonly string[] } | undefined
  )?.redirect_uris?.map((uri) => new URL(uri).port)
  const listenOptions = { timeoutMs: callbackTimeoutMs, renderPage: completionPage }

  let callback: Awaited<ReturnType<typeof OAuthCallbackServer.listen>>

  try {
    callback = await OAuthCallbackServer.listen({
      ...listenOptions,
      ...(registered?.[0] ? { port: Number(registered[0]) } : {}),
    })
  } catch {
    // The registered port is taken; a fresh registration with a fresh port is the only way through
    callback = await OAuthCallbackServer.listen(listenOptions)
  }

  try {
    const provider = providerOf(serverId, serverUrl, callback.redirectUrl, (url) => {
      void shell.openExternal(url.href)
    })

    if (!registered?.includes(new URL(callback.redirectUrl).port ?? '')) {
      // The callback could not reuse the registered port: drop the stored registration, so the
      // flow registers a client for the URI this callback actually answers
      await provider.invalidateCredentials('client')
    }

    if ((await authorizeMcp(provider, { serverUrl })) === 'REDIRECT') {
      const result = await callback.waitForCallback(await provider.state())

      await authorizeMcp(provider, {
        serverUrl,
        authorizationCode: result.code,
        ...(result.iss ? { iss: result.iss } : {}),
      })
    }
  } finally {
    await callback.close()
  }
}

// Re-exported so callers do not have to reach into the pi-mcp oauth subpath themselves
export { McpOAuthAuthorizationRequiredError }
