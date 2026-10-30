// Types and validation shared by the renderer and the main process. Keep this file free of Node
// imports: the renderer bundles it, and it has no Node runtime to resolve them against.
import { AppError } from '../core/app-error.js'
import { isRecord } from '../core/guards.js'

/**
 * MCP server configuration in the shape the desktop clients share: one `mcpServers` object keyed by
 * server name. A key is the server's id, its tool-name prefix and its display name at once, so a
 * configuration pasted from another client needs no translation.
 */
export const mcpTransports = ['stdio', 'http', 'sse'] as const

export type McpTransport = (typeof mcpTransports)[number]

export type McpServerConfig = {
  /** Inferred from the entry when the file leaves it out, which is what the shared shape does. */
  type: McpTransport
  /** stdio: the executable to spawn. */
  command?: string
  args?: string[]
  /** Plaintext by design, as the other clients store it: the file is the user's own. */
  env?: Record<string, string>
  cwd?: string
  /** http and sse: the endpoint. */
  url?: string
  headers?: Record<string, string>
  /** Parked without being deleted: not connected, and contributes no tools. */
  disabled?: boolean
}

export type McpServer = McpServerConfig & { id: string }

/**
 * `off` is a parked server; `error` keeps its message until the next attempt; `needs-auth` is a
 * remote server that answered 401, which the user resolves with the authorize button.
 */
export type McpServerStatus = 'off' | 'connecting' | 'ready' | 'error' | 'needs-auth'

/** One row of the settings page. `config` is what the editor reopens with. */
export type McpServerInfo = {
  id: string
  config: McpServerConfig
  status: McpServerStatus
  /** Tools the last successful listing returned; 0 while connecting or after a failure. */
  toolCount: number
  error: string | null
}

export type McpState = {
  servers: McpServerInfo[]
  error: string | null
}

/** A server being created or edited. `previousId` is set when the user renamed it. */
export type McpServerDraft = {
  id: string
  config: McpServerConfig
  previousId?: string
}

export const isMcpTransport = (value: unknown): value is McpTransport =>
  typeof value === 'string' && (mcpTransports as readonly string[]).includes(value)

const nonEmptyString = (value: unknown): string | undefined => {
  const text = typeof value === 'string' ? value.trim() : ''

  return text ? text : undefined
}

// Error params are strings, so an invalid value is reported as written rather than as [object Object]
const describe = (value: unknown) =>
  typeof value === 'string' ? value : (JSON.stringify(value) ?? 'unknown')

// The shared config files carry plain strings; a number or null in an env map is tolerated the way
// other clients tolerate it, because a pasted snippet is the usual way a server gets here.
const stringMap = (value: unknown, code: string): Record<string, string> | undefined => {
  if (value === undefined || value === null) {
    return undefined
  }

  if (!isRecord(value)) {
    throw new AppError(code)
  }

  const entries: Record<string, string> = {}

  for (const [key, entry] of Object.entries(value)) {
    if (entry === undefined || entry === null) {
      continue
    }

    if (typeof entry === 'string') {
      entries[key] = entry
    } else if (typeof entry === 'number' || typeof entry === 'boolean') {
      entries[key] = String(entry)
    } else {
      throw new AppError(code, { key })
    }
  }

  return Object.keys(entries).length > 0 ? entries : undefined
}

const stringList = (value: unknown): string[] | undefined => {
  if (value === undefined || value === null) {
    return undefined
  }

  if (!Array.isArray(value)) {
    throw new AppError('mcp.server.argsInvalid')
  }

  return value.map((entry) => {
    if (typeof entry === 'string') {
      return entry
    }

    if (typeof entry === 'number') {
      return String(entry)
    }

    throw new AppError('mcp.server.argsInvalid')
  })
}

/** A pasted entry says which transport it is by what it carries, so `type` is never required. */
const transportOf = (value: Record<string, unknown>): McpTransport => {
  if (value.type !== undefined) {
    if (!isMcpTransport(value.type)) {
      throw new AppError('mcp.server.typeUnknown', { type: describe(value.type) })
    }

    return value.type
  }

  return nonEmptyString(value.url) ? 'http' : 'stdio'
}

export const parseMcpServerConfig = (value: unknown): McpServerConfig => {
  if (!isRecord(value)) {
    throw new AppError('mcp.server.notObject')
  }

  const type = transportOf(value)
  const env = stringMap(value.env, 'mcp.server.envInvalid')
  const headers = stringMap(value.headers, 'mcp.server.headersInvalid')
  const cwd = nonEmptyString(value.cwd)

  if (value.disabled !== undefined && typeof value.disabled !== 'boolean') {
    throw new AppError('mcp.server.disabledInvalid')
  }

  if (type === 'stdio') {
    const command = nonEmptyString(value.command)

    if (!command) {
      throw new AppError('mcp.server.commandRequired')
    }

    const args = stringList(value.args)

    return {
      type,
      command,
      ...(args ? { args } : {}),
      ...(env ? { env } : {}),
      ...(cwd ? { cwd } : {}),
      ...(value.disabled === true ? { disabled: true } : {}),
    }
  }

  const url = nonEmptyString(value.url)

  if (!url) {
    throw new AppError('mcp.server.urlRequired')
  }

  if (!/^https?:\/\//i.test(url)) {
    throw new AppError('mcp.server.urlScheme', { url })
  }

  return {
    type,
    url,
    ...(headers ? { headers } : {}),
    ...(value.disabled === true ? { disabled: true } : {}),
  }
}

/** The key is the id, so it is only rejected when it cannot be used as one. */
const assertServerId = (value: unknown): string => {
  const id = nonEmptyString(value)

  if (!id) {
    throw new AppError('mcp.server.idRequired')
  }

  if (id.length > 64 || /\p{Cc}/u.test(id)) {
    throw new AppError('mcp.server.idInvalid', { id })
  }

  return id
}

/** The whole file: a missing `mcpServers` is an empty list, anything else invalid is an error. */
export const parseMcpServersFile = (value: unknown): Record<string, McpServerConfig> => {
  if (!isRecord(value)) {
    throw new AppError('mcp.file.notObject')
  }

  const servers = value.mcpServers

  if (servers === undefined) {
    return {}
  }

  if (!isRecord(servers)) {
    throw new AppError('mcp.file.serversInvalid')
  }

  const parsed: Record<string, McpServerConfig> = {}

  for (const [id, config] of Object.entries(servers)) {
    try {
      parsed[assertServerId(id)] = parseMcpServerConfig(config)
    } catch (error) {
      // The row is the useful part of the message: which entry failed, not just that one did
      if (error instanceof AppError) {
        throw new AppError('mcp.file.entryInvalid', { id, reason: error.code })
      }

      throw error
    }
  }

  return parsed
}

export const parseMcpServerDraft = (value: unknown): McpServerDraft => {
  if (!isRecord(value)) {
    throw new AppError('mcp.draft.notObject')
  }

  const previousId = value.previousId === undefined ? undefined : assertServerId(value.previousId)

  return {
    id: assertServerId(value.id),
    config: parseMcpServerConfig(value.config),
    ...(previousId && previousId !== value.id ? { previousId } : {}),
  }
}

/**
 * The secrets.json entry an OAuth registration and its tokens live under. Derived from the server
 * id rather than stored, so a renamed server simply gets a new entry and nothing has to be cleaned
 * up when the old one goes.
 */
export const mcpOAuthCredentialId = (serverId: string) =>
  `mcp-oauth-${segmentOf(serverId).slice(0, 40) || 'server'}-${hashOf(serverId)}`

export const mcpToolPrefix = 'mcp__'

/** Providers cap a tool name at 64 characters and accept only these, so a name is built to fit. */
const toolNameLimit = 64

const segmentOf = (value: string) => value.replace(/[^A-Za-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '')

/** FNV-1a, four base-36 characters: enough to keep two truncated names apart, short enough to afford. */
const hashOf = (value: string) => {
  let hash = 0x811c9dc5

  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193)
  }

  return (hash >>> 0).toString(36).padStart(4, '0').slice(-4)
}

/**
 * The name the model sees and the toggle is stored under. The server and tool segments are
 * sanitised because a server name is free-form while a tool name is not; the tool's own name reaches
 * the server untouched, carried beside this one instead of being parsed back out of it.
 */
export const mcpToolNamePrefix = (serverId: string) =>
  `${mcpToolPrefix}${segmentOf(serverId) || 'server'}__`

export const mcpToolName = (serverId: string, toolName: string) => {
  const full = `${mcpToolNamePrefix(serverId)}${segmentOf(toolName) || 'tool'}`

  if (full.length <= toolNameLimit) {
    return full
  }

  const suffix = `_${hashOf(toolName)}`

  return `${full.slice(0, toolNameLimit - suffix.length)}${suffix}`
}
