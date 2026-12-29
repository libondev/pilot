import type { ToolMode } from '../../../shared/tools/tool-catalog.js'
import type { ConnectionId, WorkspaceLocation } from '../../../shared/workspace/connections.js'
import type { WorkspaceBackend } from '../workspace/types.js'
import type { ToolHost, ToolModule, ToolSubjectFn } from './types.js'
import type { AgentTool } from '@earendil-works/pi-agent-core'
import { dirname } from 'node:path'
import { isRecord } from '../../../shared/core/guards.js'
import { localConnectionId } from '../../../shared/workspace/connections.js'
import { createBashTool, createGrepTool, createLsTool } from '../pi-sdk.js'
import { workspaceBackend } from '../workspace/registry.js'
import { withBackgroundMode } from './bash-background.js'
import { bashToolOptions } from './bash-windows.js'
import {
  appendToolNote,
  createPilotEditTool,
  createPilotReadTool,
  createPilotWriteTool,
} from './file-tools.js'
import { formatPathNotes, resolveExistingPath } from './path-spelling.js'
import { createRemoteBashTool } from './remote-bash.js'
import {
  createRemoteEditTool,
  createRemoteLsTool,
  createRemoteReadTool,
  createRemoteWriteTool,
} from './remote-file-tools.js'
import { createRemoteGrepTool } from './remote-grep.js'
import { connectionIdOfHost } from './types.js'

/**
 * pi's file tools, one module each so they share the list and toggles of the custom ones.
 * Schemas stay pi's; `read`, `edit` and `write` add UTF-8, line-ending and error-message guards.
 * Remote workspaces use POSIX path semantics and execute every operation through the workspace backend.
 */
type BuiltinDefinition = {
  name: string
  create: (cwd: string) => AgentTool<any>
  locked?: boolean
  defaultMode?: ToolMode
  /** Loaded alongside this tool; see `ToolModule`. */
  loadsWith?: readonly string[]
  /** One sentence for the system prompt while the tool is enabled, as any other module has. */
  guideline?: string
  /** See `ToolModule.replay`. */
  replay?: 'safe' | 'unsafe'
  /** See `ToolModule.concurrencySafe`. */
  concurrencySafe?: boolean
  /** See `ToolModule.subject`. */
  subject?: ToolSubjectFn
}

const pathSubject: ToolSubjectFn = (args) => {
  const path = (args as { path?: unknown } | undefined)?.path

  return typeof path === 'string' && path.trim() ? { path } : undefined
}

const commandSubject: ToolSubjectFn = (args) => {
  const command = (args as { command?: unknown } | undefined)?.command

  if (typeof command !== 'string' || !command.trim()) {
    return undefined
  }

  return { command: command.length > 240 ? `${command.slice(0, 240)}…` : command }
}

const definitions: BuiltinDefinition[] = [
  // Locked: every other file tool assumes the model has read what it is about to change
  {
    name: 'read',
    create: createPilotReadTool,
    locked: true,
    replay: 'safe',
    concurrencySafe: true,
    subject: pathSubject,
  },
  {
    name: 'bash',
    create: createBashTool,
    loadsWith: ['background'],
    subject: commandSubject,
    guideline:
      'Reserve `bash` for running commands (builds, tests, git, scripts, package managers) — use `grep` for content search, `find` for finding files, `ls` for listing a directory, `read` for reading files, and `edit`/`write` for file changes instead of shell `grep`/`rg`/`find`/`ls`/`cat`/`sed`/redirection. `grep` and `find` respect `.gitignore`; relative paths resolve against the workspace folders without Windows shell path translation, and file edits stay roll-backable with the turn. A long-lived command such as a dev server runs with `background: true`, never with a trailing `&`: reuse its URL and stop it through the `background` tool when no longer needed. A network command keeps its errors visible (`curl -S`) and retries a reset link (`--retry 3 --retry-all-errors`). A chain joined with `;` fails when its last command fails, so end an exploratory chain with `:`; and a read that may miss must keep its stderr, or the call reports a bare exit code with no reason.',
  },
  { name: 'edit', create: createPilotEditTool, subject: pathSubject },
  { name: 'write', create: createPilotWriteTool, subject: pathSubject },
  { name: 'grep', create: createGrepTool, replay: 'safe', concurrencySafe: true },
  // `find` is ours (tools/find.ts): pi's shells out to `fd`, which it has to download
  { name: 'ls', create: createLsTool, replay: 'safe', concurrencySafe: true },
]

/** Host skill folders are read-only from a remote workspace; only these tools open them. */
const hostReadableTools = new Set(['read', 'ls', 'grep'])

/** Only lookup tools may retry alternate Unicode spellings; `write` must keep the literal name. */
const spellingFallbackTools = new Set(['read', 'edit'])

/**
 * A tool that takes a `path` resolves it against the single directory it was built with, which in a
 * workspace is only the primary folder, so the path is made absolute here before the tool sees it.
 * When the model named no folder the result says which one it landed in, so a bare path in a
 * multi-folder workspace cannot be read into the wrong project without the model noticing. A tool
 * with no path argument (`bash`) is left exactly as pi built it.
 */
export const withResolvedPath = (
  tool: AgentTool<any>,
  name: string,
  host: ToolHost,
  sessionConnectionId: ConnectionId,
  backend?: WorkspaceBackend | null,
): AgentTool<any> => {
  const properties = (tool.parameters as { properties?: Record<string, unknown> })?.properties

  if (!properties || !('path' in properties)) {
    return tool
  }

  const execute = tool.execute
  const localTools = new Map<string, AgentTool<any>>()
  const isAllowedLocation = (location: WorkspaceLocation) =>
    location.connectionId === sessionConnectionId ||
    (location.connectionId === localConnectionId && hostReadableTools.has(name))

  return {
    ...tool,
    execute: async (toolCallId, params, signal, onUpdate) => {
      const args = params as { path?: unknown }

      if (typeof args.path !== 'string') {
        return execute(toolCallId, params, signal, onUpdate)
      }

      const resolved = spellingFallbackTools.has(name)
        ? await resolveExistingPath(args.path, host.resolvePath, {
            backend,
            allowedConnection: isAllowedLocation,
          })
        : { ...host.resolvePath(args.path), matchedSpelling: null }
      const targetConnection = resolved.location.connectionId
      const notes = formatPathNotes(resolved.note, resolved.matchedSpelling)

      // A host skill folder resolved from a remote workspace: run this call on the host instead
      if (targetConnection !== sessionConnectionId) {
        if (targetConnection !== localConnectionId) {
          throw new Error(
            `Cannot ${name} ${resolved.path}: it belongs to another connection than this workspace.`,
          )
        }

        if (!hostReadableTools.has(name)) {
          throw new Error(
            `Skill files on this computer are read-only from a remote workspace: ${resolved.path}. Edit them from a local workspace.`,
          )
        }

        let localTool = localTools.get(name)

        if (!localTool) {
          const definition = definitions.find((entry) => entry.name === name)

          if (!definition) {
            throw new Error(`No host tool can ${name} ${resolved.path}.`)
          }

          localTool = withPreparedArguments(definition.create(dirname(resolved.path)))
          localTools.set(name, localTool)
        }

        const localResult = await localTool.execute(
          toolCallId,
          { ...(args as Record<string, unknown>), path: resolved.path } as typeof params,
          signal,
          onUpdate,
        )

        return notes ? appendToolNote(localResult, notes) : localResult
      }

      const result = await execute(
        toolCallId,
        { ...(args as Record<string, unknown>), path: resolved.path } as typeof params,
        signal,
        onUpdate,
      )

      return notes ? appendToolNote(result, notes) : result
    },
  }
}

/**
 * Pilot invokes `tool.execute` directly rather than through pi's `AgentSession`, so any tool with
 * `prepareArguments` runs it here before executing.
 */
const withPreparedArguments = (tool: AgentTool<any>): AgentTool<any> => {
  const prepare = tool.prepareArguments

  if (!prepare) {
    return tool
  }

  const execute = tool.execute

  return {
    ...tool,
    execute: (toolCallId, params, signal, onUpdate) =>
      execute(toolCallId, prepare(isRecord(params) ? { ...params } : params), signal, onUpdate),
  }
}

/**
 * A command that fails without printing anything hid its own error behind `-s`, `--quiet` or
 * `>/dev/null`, and the model reads the bare exit code as the whole story. Naming that costs one line.
 */
const withSilentFailureHint = (tool: AgentTool<any>): AgentTool<any> => {
  const execute = tool.execute

  return {
    ...tool,
    // Rest args, so the context pi passes as a fifth argument reaches the tool
    execute: async (...args) => {
      const result = await execute(...args)
      const last = result.content.at(-1)

      if (!result.isError || last?.type !== 'text' || !last.text.startsWith('(no output)')) {
        return result
      }

      return appendToolNote(
        result,
        'The command printed nothing, which -s, --quiet or >/dev/null causes: rerun it without them to read the error.',
      )
    },
  }
}

const remoteToolOf = (
  name: string,
  context: { connectionId: string; backend: ReturnType<typeof workspaceBackend>; cwd: string },
): AgentTool<any> | null => {
  switch (name) {
    case 'read':
      return createRemoteReadTool(context)
    case 'write':
      return createRemoteWriteTool(context)
    case 'edit':
      return createRemoteEditTool(context)
    case 'grep':
      return createRemoteGrepTool(context)
    case 'ls':
      return createRemoteLsTool(context)
    default:
      return null
  }
}

// Declared up front by default: pi's file tools are few and almost always useful
export const builtinModules: ToolModule[] = definitions.map((definition) => ({
  name: definition.name,
  group: 'workspace',
  locked: definition.locked === true,
  defaultMode: definition.defaultMode ?? 'always',
  ...(definition.loadsWith ? { loadsWith: definition.loadsWith } : {}),
  ...(definition.guideline ? { guideline: definition.guideline } : {}),
  ...(definition.replay ? { replay: definition.replay } : {}),
  ...(definition.concurrencySafe === true ? { concurrencySafe: true } : {}),
  ...(definition.subject ? { subject: definition.subject } : {}),
  create: (host) => {
    // The run hands either a record or a function of its own; the hook reads it once per spawn
    const env = host.env
    const connectionId = connectionIdOfHost(host)
    const remote = connectionId !== localConnectionId
    const backend = remote ? workspaceBackend(connectionId) : null
    const envFn = typeof env === 'function' ? env : () => env ?? {}
    let tool: AgentTool<any>

    if (definition.name === 'bash') {
      const syncBash =
        remote && backend
          ? createRemoteBashTool({ connectionId, backend, cwd: host.cwd, env: envFn })
          : createBashTool(
              host.cwd,
              // Windows switches the console to UTF-8 first, so a native program's output reaches
              // the model unbroken; the command itself travels in pi's own environment variable
              bashToolOptions(envFn),
            )

      tool = withBackgroundMode(withSilentFailureHint(syncBash), host)
    } else {
      tool =
        (remote && backend
          ? remoteToolOf(definition.name, { connectionId, backend, cwd: host.cwd })
          : null) ?? definition.create(host.cwd)
    }

    const prepared = withPreparedArguments(
      withResolvedPath(tool, definition.name, host, connectionId, backend),
    )

    return {
      ...prepared,
      ...(definition.concurrencySafe === true ? { concurrencySafe: true } : {}),
      ...(definition.subject ? { subject: definition.subject } : {}),
    } as typeof prepared
  },
}))
