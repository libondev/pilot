import type { ToolMode } from '../../../shared/tools/tool-catalog.js'
import type { ResolvedPath } from './paths.js'
import type { ToolModule } from './types.js'
import type { AgentTool, AgentToolResult } from '@earendil-works/pi-agent-core'
import {
  createBashTool,
  createEditTool,
  createGrepTool,
  createLsTool,
  createReadTool,
  createWriteTool,
} from '@earendil-works/pi-coding-agent'
import { bashToolOptions } from './bash-windows.js'

/**
 * pi's file tools, one module each so they share the list and toggles of the custom ones.
 * Descriptions and schemas stay pi's: model-facing and already tuned.
 */
type BuiltinDefinition = {
  name: string
  create: (cwd: string) => AgentTool<any>
  locked?: boolean
  defaultMode?: ToolMode
  /** One sentence for the system prompt while the tool is enabled, as any other module has. */
  guideline?: string
}

const definitions: BuiltinDefinition[] = [
  // Locked: every other file tool assumes the model has read what it is about to change
  { name: 'read', create: createReadTool, locked: true },
  {
    name: 'bash',
    create: createBashTool,
    guideline:
      'Prefer the file tools for changes: a file written by shell redirection, sed, tee or a script is only caught when git sees it, and it cannot be rolled back with the turn. A network command keeps its errors visible (`curl -S`) and retries a reset link (`--retry 3 --retry-all-errors`).',
  },
  { name: 'edit', create: createEditTool },
  { name: 'write', create: createWriteTool },
  { name: 'grep', create: createGrepTool },
  // `find` is ours (tools/find.ts): pi's shells out to `fd`, which it has to download
  // On demand: a single folder listing is one search away, and `find` covers the rest
  { name: 'ls', create: createLsTool, defaultMode: 'lazy' },
]

/**
 * The note goes after the tool's own output: `read` numbers lines, so anything prepended would shift
 * every number the model then uses to place an edit.
 */
const withNote = (result: AgentToolResult<any>, note: string) => {
  const content = [...result.content]
  const last = content.at(-1)

  if (last?.type === 'text') {
    content[content.length - 1] = { ...last, text: `${last.text}\n\n${note}` }
  } else {
    content.push({ type: 'text', text: note })
  }

  return { ...result, content }
}

/**
 * A tool that takes a `path` resolves it against the single directory it was built with, which in a
 * workspace is only the primary folder, so the path is made absolute here before the tool sees it.
 * When the model named no folder the result says which one it landed in, so a bare path in a
 * multi-folder workspace cannot be read into the wrong project without the model noticing. A tool
 * with no path argument (`bash`) is left exactly as pi built it.
 */
const withResolvedPath = (
  tool: AgentTool<any>,
  resolvePath: (path: string) => ResolvedPath,
): AgentTool<any> => {
  const properties = (tool.parameters as { properties?: Record<string, unknown> })?.properties

  if (!properties || !('path' in properties)) {
    return tool
  }

  const execute = tool.execute

  return {
    ...tool,
    execute: async (toolCallId, params, signal, onUpdate) => {
      const args = params as { path?: unknown }

      if (typeof args.path !== 'string') {
        return execute(toolCallId, params, signal, onUpdate)
      }

      const resolved = resolvePath(args.path)
      const result = await execute(
        toolCallId,
        { ...(args as Record<string, unknown>), path: resolved.path } as typeof params,
        signal,
        onUpdate,
      )

      return resolved.note ? withNote(result, resolved.note) : result
    },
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

      return withNote(
        result,
        'The command printed nothing, which -s, --quiet or >/dev/null causes: rerun it without them to read the error.',
      )
    },
  }
}

// Declared up front by default: pi's file tools are few and almost always useful
export const builtinModules: ToolModule[] = definitions.map((definition) => ({
  name: definition.name,
  group: 'workspace',
  locked: definition.locked === true,
  defaultMode: definition.defaultMode ?? 'always',
  ...(definition.guideline ? { guideline: definition.guideline } : {}),
  create: (host) => {
    // The run hands either a record or a function of its own; the hook reads it once per spawn
    const env = host.env
    const tool =
      definition.name === 'bash'
        ? withSilentFailureHint(
            createBashTool(
              host.cwd,
              // Windows hands the shell a script through the command line, which rewrites its
              // backslashes; this reads it from a file instead, and fixes the output code page
              bashToolOptions(typeof env === 'function' ? env : () => env ?? {}),
            ),
          )
        : definition.create(host.cwd)

    return withResolvedPath(tool, host.resolvePath)
  },
}))
