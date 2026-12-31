import type {
  McpServer,
  McpServerDraft,
  McpServerStatus,
  McpState,
} from '../../../shared/mcp/mcp-schema.js'
import type { Settings } from '../../../shared/settings/settings-schema.js'
import type { ToolModule } from '../tools/types.js'
import type { AgentTool, AgentToolResult } from '@earendil-works/pi-agent-core'
import type { Tool } from '@earendil-works/pi-ai'
import type { McpTransport, Tool as McpServerTool } from '@earendil-works/pi-mcp'
import {
  McpAuthRequiredError,
  McpClient,
  StdioTransport,
  StreamableHttpTransport,
} from '@earendil-works/pi-mcp'
import { McpOAuthAuthorizationRequiredError } from '@earendil-works/pi-mcp/oauth'
import { app, ipcMain } from 'electron'
import { backoffRetry } from 'pxd/utils/backoff-retry'
import { AppError } from '../../../shared/core/app-error.js'
import { isRecord, messageOf, stringOf } from '../../../shared/core/guards.js'
import { redactSecrets } from '../../../shared/core/redact.js'
import { capMiddleText, truncateText } from '../../../shared/core/text.js'
import { withTimeout } from '../../../shared/core/timeout.js'
import { ipcChannels } from '../../../shared/ipc/channels.js'
import {
  mcpToolConcurrencySafe,
  mcpToolName,
  mcpToolNamePrefix,
  parseMcpServerDraft,
} from '../../../shared/mcp/mcp-schema.js'
import {
  deleteMcpServer,
  mcpServersFile,
  readMcpServers,
  saveMcpServer,
} from '../../../shared/mcp/mcp-servers.js'
import { settingsKeys } from '../../../shared/settings/settings-keys.js'
import { broadcastToWindows } from '../broadcast.js'
import { createFileStore } from '../file-store.js'
import { emitConfigChange } from '../hooks/emit.js'
import { logError } from '../log.js'
import { currentSettings } from '../settings-store.js'
import { writeSettings } from '../settings-write.js'
import { authorizeServer, NeedsAuthorizationError, silentProvider } from './oauth.js'

/** MCP servers are child processes, so this file owns their lifecycle; the registry reads a snapshot. */

type McpTool = {
  /** What the model sees and the toggle is stored under. */
  name: string
  /** What the server knows; `tools/call` must send this one, not the sanitised name. */
  original: string
  description: string
  inputSchema: Record<string, unknown>
  /** The shape of `structuredContent`; absent when the server declares none. */
  outputSchema?: Record<string, unknown>
  /** Safe to run beside another tool call; from the server's own read-only annotation. */
  concurrencySafe: boolean
}

type Connection = {
  client: McpClient
  tools: McpTool[]
}

type ServerState = {
  status: McpServerStatus
  error: string | null
}

const connectTimeoutMs = 15_000
const callTimeoutMs = 60_000
/** One result may not eat the context: the model reads a shortened copy with a note. */
const maxOutputChars = 25_000
/** Where the cut lands: the head names the file or the command, the tail holds the error. */
const outputHeadShare = 0.6
/** How many stderr lines a failure keeps, enough to explain a crash and short enough to show. */
const stderrTailLines = 8
/** A bound no real tool description reaches, kept so one server cannot flood the request. */
const maxToolDescriptionChars = 4000

const connections = new Map<string, Connection>()
const states = new Map<string, ServerState>()
/** One attempt per server; a restart replaces it and leaves the old one to discard itself. */
const attempts = new Map<string, Promise<void>>()
/** Bumped on every start and disconnect; older work checks this before installing anything. */
const generations = new Map<string, number>()
let mcpStarted = false

const bumpGeneration = (id: string) => {
  const next = (generations.get(id) ?? 0) + 1

  generations.set(id, next)

  return next
}

const setState = (id: string, state: ServerState) => {
  states.set(id, state)
  broadcastToWindows(ipcChannels.mcp.changed, snapshot())
}

let serverConfigStore: ReturnType<typeof createFileStore<McpServer[]>> | undefined

export const snapshot = (): McpState => {
  let servers: McpServer[] = []
  let error: string | null = null

  if (serverConfigStore) {
    const state = serverConfigStore.get()
    servers = state.value
    error = state.error
  } else {
    try {
      servers = readMcpServers()
    } catch (cause) {
      error = messageOf(cause)
    }
  }

  return {
    servers: servers.map(({ id, ...config }) => {
      const stored = states.get(id)

      return {
        id,
        config,
        // A server nobody started yet is off, not connecting: a hand-added entry must not pretend
        status: config.disabled === true ? 'off' : (stored?.status ?? 'off'),
        toolCount: connections.get(id)?.tools.length ?? 0,
        error: stored?.error ?? null,
      }
    }),
    error,
  }
}

const failureText = (cause: unknown, tail: readonly string[]) => {
  const message = redactSecrets(messageOf(cause))

  return tail.length > 0 ? `${message}\n${tail.join('\n')}` : message
}

const transportOf = (server: McpServer, tail: string[]): McpTransport => {
  if (server.type === 'http') {
    if (!server.url) {
      throw new AppError('mcp.server.urlRequired')
    }

    // The silent provider refreshes a stored token on its own, and a server nobody authorized yet
    // fails with 401 instead of opening a browser at startup
    return new StreamableHttpTransport({
      url: server.url,
      ...(server.headers ? { headers: server.headers } : {}),
      authProvider: silentProvider(server.id, server.url),
    })
  }

  return new StdioTransport({
    command: server.command ?? '',
    ...(server.args ? { args: server.args } : {}),
    env: server.env as Record<string, string> | undefined,
    inheritEnv: true,
    ...(server.cwd ? { cwd: server.cwd } : {}),
    stderr: 'pipe',
    onStderr: (chunk: string) => {
      for (const line of chunk.split('\n')) {
        if (!line.trim()) {
          continue
        }

        tail.push(redactSecrets(line.trim()).slice(0, 500))

        if (tail.length > stderrTailLines) {
          tail.shift()
        }
      }
    },
  })
}

const open = async (server: McpServer, tail: string[]) => {
  const transport = transportOf(server, tail)
  // The version travels in the handshake, so a server log is enough to tell which build it talked to
  const client = new McpClient({
    name: 'pilot',
    version: app.getVersion(),
    requestTimeoutMs: callTimeoutMs,
  })

  try {
    await withTimeout(
      client.connect(transport),
      connectTimeoutMs,
      () => new AppError('mcp.connection.timeout', { label: 'connect', ms: connectTimeoutMs }),
    )
  } catch (error) {
    // A half-open transport would keep the child process alive after a failed handshake
    await client.close().catch(() => undefined)

    throw error
  }

  try {
    const listed = await withTimeout(
      client.listTools(),
      connectTimeoutMs,
      () => new AppError('mcp.connection.timeout', { label: 'tools/list', ms: connectTimeoutMs }),
    )

    return {
      client,
      tools: toolEntries(server.id, listed, server.serialTools === true),
    }
  } catch (error) {
    await client.close().catch(() => undefined)

    throw error
  }
}

/** A server writes its own descriptions; a pathological one must not fill the prompt on its own. */
const capText = (text: string, limit: number, note: string) => {
  const cut = truncateText(text, limit)

  return cut === text ? text : `${cut}\n\n${note}`
}

const toolEntries = (
  serverId: string,
  tools: readonly McpServerTool[],
  serialTools: boolean,
): McpTool[] =>
  tools.map((entry) => ({
    name: mcpToolName(serverId, entry.name),
    original: entry.name,
    // The description is the instruction the model follows, so it is sent as written up to a bound
    // no real server reaches
    description: capText(
      entry.description?.trim() || entry.name,
      maxToolDescriptionChars,
      '[description truncated]',
    ),
    inputSchema: isRecord(entry.inputSchema) ? entry.inputSchema : { type: 'object' },
    ...(isRecord(entry.outputSchema) ? { outputSchema: entry.outputSchema } : {}),
    concurrencySafe: mcpToolConcurrencySafe(entry.annotations, serialTools),
  }))

/**
 * Closes what is connected without invalidating an attempt: `connect` starts from a clean slate, and
 * bumping the generation here would make the caller's own attempt look stale.
 */
const closeConnection = async (id: string) => {
  const connection = connections.get(id)

  if (!connection) {
    return
  }

  connections.delete(id)
  // pi's stdio transport kills the whole process tree on close (taskkill /T /F on Windows, a
  // process-group SIGTERM then SIGKILL elsewhere), so no process bookkeeping is kept here
  await connection.client.close().catch(() => undefined)
}

/** Closes and invalidates any handshake still in flight. */
const disconnect = async (id: string) => {
  bumpGeneration(id)
  await closeConnection(id)
}

/** A removed or renamed server leaves its tool switches behind, where they can never apply again. */
const forgetToolToggles = (serverId: string) => {
  let stored: Settings = {}

  try {
    stored = currentSettings()
  } catch {
    return
  }

  const toggles = stored[settingsKeys.tools.toggles]

  if (!isRecord(toggles)) {
    return
  }

  const prefix = mcpToolNamePrefix(serverId)
  const kept = Object.entries(toggles).filter(([name]) => !name.startsWith(prefix))

  if (kept.length === Object.keys(toggles).length) {
    return
  }

  try {
    writeSettings({ [settingsKeys.tools.toggles]: Object.fromEntries(kept) })
  } catch (error) {
    logError('mcp', 'failed to drop stale tool toggles', error)
  }
}

/** `fresh` starts a new attempt; the old one finishes into a stale generation and discards itself. */
const connect = (server: McpServer, fresh = false): Promise<void> => {
  const running = attempts.get(server.id)

  if (running && !fresh) {
    return running
  }

  const generation = bumpGeneration(server.id)
  const current = () => generations.get(server.id) === generation
  const tail: string[] = []
  const attempt = (async () => {
    await closeConnection(server.id)

    if (!current()) {
      return
    }

    setState(server.id, { status: 'connecting', error: null })

    try {
      const connection = await backoffRetry(() => open(server, tail), {
        maxRetries: 1,
        baseDelay: 2000,
        // Only a remote server worth retrying: a stdio failure is a bad command, not a hiccup.
        retryable: (error) =>
          server.type === 'http' &&
          !needsAuthorization(error) &&
          !(error instanceof AppError && error.code !== 'mcp.connection.timeout'),
      })

      if (!current()) {
        await connection.client.close().catch(() => undefined)

        return
      }

      connections.set(server.id, connection)
      setState(server.id, { status: 'ready', error: null })
    } catch (error) {
      if (!current()) {
        return
      }

      setState(
        server.id,
        needsAuthorization(error)
          ? { status: 'needs-auth', error: null }
          : { status: 'error', error: failureText(error, tail) },
      )
    }
  })().finally(() => {
    // A fresh attempt may already have replaced this one in the map
    if (attempts.get(server.id) === attempt) {
      attempts.delete(server.id)
    }
  })

  attempts.set(server.id, attempt)

  return attempt
}

/** A remote server that answered 401, or one whose stored token could not be refreshed. */
const needsAuthorization = (error: unknown) =>
  error instanceof NeedsAuthorizationError ||
  error instanceof McpOAuthAuthorizationRequiredError ||
  error instanceof McpAuthRequiredError

/** The live client, reconnected once when the process died since the last call. */
const clientOf = async (id: string) => {
  const live = connections.get(id)

  if (live) {
    return live
  }

  const server = readMcpServers().find((entry) => entry.id === id)

  if (!server || server.disabled === true) {
    throw new Error(`MCP server "${id}" is not available.`)
  }

  await connect(server)

  const reconnected = connections.get(id)

  if (!reconnected) {
    throw new Error(
      states.get(id)?.status === 'needs-auth'
        ? `MCP server "${id}" needs authorization in settings.`
        : `MCP server "${id}" could not be started.`,
    )
  }

  return reconnected
}

const capOutput = (text: string) =>
  capMiddleText(
    text,
    maxOutputChars,
    Math.floor(maxOutputChars * outputHeadShare),
    (removed) => `…[${removed} characters omitted from the middle of this output]…`,
  )

/**
 * MCP content is richer than a tool result: audio, resource links and embedded resources are
 * flattened to text, and a long block is cut so one call cannot flood the conversation.
 */
const contentOf = (blocks: readonly { type: string; [key: string]: unknown }[]) => {
  const content: AgentToolResult<unknown>['content'] = []

  for (const block of blocks) {
    if (block.type === 'text' && typeof block.text === 'string') {
      content.push({
        type: 'text',
        text: capOutput(block.text),
      })
      continue
    }

    if (block.type === 'image' && typeof block.data === 'string') {
      content.push({
        type: 'image',
        data: block.data,
        mimeType: stringOf(block.mimeType) || 'image/png',
      })
      continue
    }

    if (block.type === 'resource' && isRecord(block.resource)) {
      const resource = block.resource
      const text = stringOf(resource.text)

      content.push({
        type: 'text',
        text: text ? capOutput(text) : `[resource: ${stringOf(resource.uri) ?? ''}]`,
      })
      continue
    }

    if (block.type === 'resource_link') {
      content.push({
        type: 'text',
        text: `[link: ${stringOf(block.name) ?? stringOf(block.uri) ?? ''} ${stringOf(block.uri) ?? ''}]`,
      })
      continue
    }

    content.push({ type: 'text', text: `[${block.type} content is not supported]` })
  }

  return content
}

const invoke = async (id: string, tool: McpTool, args: unknown) => {
  const { client } = await clientOf(id)
  const result = await client.callTool(tool.original, isRecord(args) ? args : {})

  return {
    content: contentOf(result.content as readonly { type: string }[]),
    details: { server: id, tool: tool.original },
    ...(result.structuredContent === undefined
      ? {}
      : {
          structuredContent:
            result.structuredContent as AgentToolResult<unknown>['structuredContent'],
        }),
    ...(result.isError === true ? { isError: true } : {}),
  } satisfies AgentToolResult<unknown>
}

/** Calls one tool of a configured server from a hook, without going through the tool registry. */
export const callHookTool = async (server: string, tool: string, args: unknown) => {
  const connection = connections.get(server)
  const selected = connection?.tools.find((entry) => entry.name === tool || entry.original === tool)

  if (!connection || !selected) {
    throw new AppError('hooks.mcp.toolNotFound', { server, tool })
  }

  return invoke(server, selected, args)
}

const toolModuleOf = (id: string, tool: McpTool): ToolModule => ({
  name: tool.name,
  group: 'mcp' as const,
  serverId: id,
  // The model needs the prefix to tell two servers' tools apart; a person reading the settings
  // list only wants the name the server gave it
  displayName: tool.original,
  description: tool.description,
  ...(tool.concurrencySafe ? { concurrencySafe: true } : {}),
  create: () =>
    ({
      name: tool.name,
      label: `${id}: ${tool.original}`,
      description: tool.description,
      parameters: tool.inputSchema as unknown as Tool['parameters'],
      ...(tool.outputSchema
        ? {
            outputSchema: tool.outputSchema as unknown as NonNullable<AgentTool['outputSchema']>,
          }
        : {}),
      ...(tool.concurrencySafe ? { concurrencySafe: true } : {}),
      execute: async (_toolCallId, params) => invoke(id, tool, params),
    }) as AgentTool<any>,
})

/**
 * The registry's view: one module per tool the connected servers listed. Read synchronously on every
 * run, which is why a connection that is still starting has no tools yet.
 */
export const mcpToolModules = (): ToolModule[] =>
  [...connections.entries()].flatMap(([id, connection]) =>
    connection.tools.map((tool) => toolModuleOf(id, tool)),
  )

export const mcpToolsOfServer = (serverId: string): ToolModule[] => {
  const connection = connections.get(serverId)

  return connection ? connection.tools.map((tool) => toolModuleOf(serverId, tool)) : []
}

export const pendingMcpNamespaces = (): { serverId: string; namespace: string }[] =>
  [...states.entries()]
    .filter(([, state]) => state.status === 'connecting')
    .map(([serverId]) => ({
      serverId,
      // `pi-codemode`'s pendingNamespaceOf expects the namespace without its trailing `__`.
      namespace: mcpToolNamePrefix(serverId).replace(/__$/, ''),
    }))

/**
 * How long a conversation's first turn waits for servers that are still starting: that turn freezes
 * the tool list into the conversation, so a missing server would be missing for good.
 */
const readyWaitMs = 1500

/** Hook tool calls wait for one connecting server instead of failing while its handshake runs. */
export const whenMcpServerReady = async (id: string, ms = 15_000, signal?: AbortSignal) => {
  if (!mcpStarted) {
    startMcpServers()
  }

  const attempt = attempts.get(id)

  if (!attempt) {
    return
  }

  signal?.throwIfAborted()

  let timer: ReturnType<typeof setTimeout> | undefined
  let onAbort: (() => void) | undefined

  try {
    await Promise.race([
      attempt,
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, ms)
        timer.unref()
      }),
      ...(signal
        ? [
            new Promise<void>((_resolve, reject) => {
              onAbort = () => reject(new Error('aborted'))
              signal.addEventListener('abort', onAbort, { once: true })
            }),
          ]
        : []),
    ])
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer)
    }

    if (signal && onAbort) {
      signal.removeEventListener('abort', onAbort)
    }
  }
}

export const whenMcpReady = async (ms = readyWaitMs) => {
  if (!mcpStarted) {
    startMcpServers()
  }

  const running = [...attempts.values()]

  if (running.length === 0) {
    return
  }

  let timer: ReturnType<typeof setTimeout> | undefined

  try {
    await Promise.race([
      Promise.allSettled(running),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, ms)
        timer.unref()
      }),
    ])
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer)
    }
  }
}

/** Starts every enabled server, each on its own: one failure never delays another. */
export const startMcpServers = () => {
  if (mcpStarted) {
    return
  }

  let servers: McpServer[] = []

  try {
    servers = readMcpServers()
  } catch (error) {
    logError('mcp', 'failed to read mcp-servers.json', error)

    return
  }

  mcpStarted = true

  for (const server of servers) {
    if (server.disabled !== true) {
      void connect(server)
    }
  }
}

/** The entry without its id, so two rows compare by the config that decides how they connect. */
const configKeyOf = (server: McpServer) => {
  const { id: _, ...config } = server

  return JSON.stringify(config)
}

/** What the last reconciliation saw, so a watcher event can tell an outside edit from our own write. */
const knownConfigs = new Map<string, string>()

const rememberConfigs = (servers: readonly McpServer[]) => {
  knownConfigs.clear()

  for (const server of servers) {
    knownConfigs.set(server.id, configKeyOf(server))
  }
}

/**
 * Applies what a change to the file did, whoever wrote it: new and changed servers reconnect, removed
 * and disabled ones drop. Our own saves refresh `knownConfigs` first, so their connect happens in the
 * IPC handler instead.
 */
const reconcileServers = async (servers: readonly McpServer[]) => {
  const seen = new Map(servers.map((server) => [server.id, configKeyOf(server)]))
  const changed = servers.filter((server) => seen.get(server.id) !== knownConfigs.get(server.id))
  const removed = [...knownConfigs.keys()].filter((id) => !seen.has(id))

  rememberConfigs(servers)

  for (const id of removed) {
    await disconnect(id)
    forgetToolToggles(id)
    states.delete(id)
  }

  for (const server of changed) {
    await disconnect(server.id)

    if (server.disabled === true) {
      states.delete(server.id)

      continue
    }

    void connect(server, true)
  }
}

/** Ends every child process; called on the way out so no `npx` survives the app. */
export const stopMcpServers = async () => {
  mcpStarted = false
  await Promise.all([...connections.keys()].map((id) => disconnect(id)))
}

const restart = async (id: string) => {
  // `disconnect` bumps the generation, so a pending attempt can no longer report ready; `fresh`
  // starts a new one instead of handing back that same promise
  await disconnect(id)

  const server = readMcpServers().find((entry) => entry.id === id)

  if (server && server.disabled !== true) {
    await connect(server, true)
  }

  return snapshot()
}

/**
 * Stores a server and applies it: the file first, then the reconnect, the stale process and the tool
 * toggles. Writing through here keeps the watcher's baseline, a renamed id's process and its stored
 * toggles consistent.
 */
export const applyMcpServer = async (draft: McpServerDraft) => {
  saveMcpServer(draft)
  // Before the watcher fires: this write is ours, its connect happens right below
  rememberConfigs(readMcpServers())

  // Both keys can be live: a rename leaves the old process running under the old id
  await disconnect(draft.id)

  if (draft.previousId) {
    await disconnect(draft.previousId)
    forgetToolToggles(draft.previousId)
  }

  if (draft.config.disabled !== true) {
    await connect({ id: draft.id, ...draft.config }, true)
  } else {
    states.delete(draft.id)
  }

  return snapshot()
}

/** Removes a server, its process, its toggles and its state, whoever asked for the delete. */
export const removeMcpServer = async (id: string) => {
  await disconnect(id)
  deleteMcpServer(id)
  // Before the watcher fires: this deletion is ours and its cleanup happens right here
  rememberConfigs(readMcpServers())
  forgetToolToggles(id)
  states.delete(id)
  broadcastToWindows(ipcChannels.mcp.changed, snapshot())

  return snapshot()
}

export const registerMcp = () => {
  // The file is edited by hand or by another process as often as by this app: the page always shows
  // what is in it, and an outside change connects on its own.
  const config = createFileStore(mcpServersFile(), readMcpServers, [])
  serverConfigStore = config

  const initial = config.get()

  if (!initial.error) {
    rememberConfigs(initial.value)
  }

  config.subscribe((state) => {
    if (state.error) {
      // A file that does not parse changes nothing connectable; the error rides in the snapshot
      broadcastToWindows(ipcChannels.mcp.changed, snapshot())

      return
    }

    void reconcileServers(state.value)
    broadcastToWindows(ipcChannels.mcp.changed, snapshot())
    emitConfigChange(mcpServersFile())
  })

  ipcMain.handle(ipcChannels.mcp.get, () => snapshot())

  ipcMain.handle(ipcChannels.mcp.save, (_event, value: unknown) =>
    applyMcpServer(parseMcpServerDraft(value)),
  )

  ipcMain.handle(ipcChannels.mcp.delete, (_event, value: unknown) =>
    removeMcpServer(typeof value === 'string' ? value : ''),
  )

  ipcMain.handle(ipcChannels.mcp.restart, (_event, value: unknown) =>
    restart(typeof value === 'string' ? value : ''),
  )

  // Long by design: it waits for the browser. The page shows the row as busy meanwhile.
  ipcMain.handle(ipcChannels.mcp.authorize, async (_event, value: unknown) => {
    const id = typeof value === 'string' ? value : ''
    const server = readMcpServers().find((entry) => entry.id === id)

    if (!server || server.type !== 'http' || !server.url) {
      throw new AppError('mcp.oauth.onlyHttp')
    }

    await authorizeServer(id, server.url)
    await disconnect(id)
    await connect(server, true)

    return snapshot()
  })
}
