import type { McpServerConfig } from '../../../shared/mcp/mcp-schema.js'
import type { SettingsPatch, SettingsValue } from '../../../shared/settings/settings-schema.js'
import { existsSync, rmSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'
import * as z from 'zod'
import { parseMcpServerDraft } from '../../../shared/mcp/mcp-schema.js'
import { readMcpServers } from '../../../shared/mcp/mcp-servers.js'
import { settingsKeys } from '../../../shared/settings/settings-keys.js'
import { readSettings } from '../../../shared/settings/settings.js'
import { writeTextAtomically } from '../../../shared/storage/json-file.js'
import { chatModesDir } from '../chat-modes.js'
import { applyMcpServer, removeMcpServer, snapshot as mcpSnapshot } from '../mcp/manager.js'
import { applySettingsPatch, asSettingValue } from '../settings.js'
import { defineTool } from './define.js'
import { appConfigActions, appConfigName } from './types.js'

/**
 * The one tool that changes Pilot from inside Pilot.
 *
 * Everything it touches already exists as an IPC handler for a settings page; the tool exists
 * because a config write has requirements a plain `write` cannot meet: settings go through the key
 * whitelist and the atomic patch writer, an MCP save reconnects and clears the toggles of a renamed
 * id, and a command or a mode is a frontmatter file whose parse failure is otherwise silent.
 *
 * Knowledge that does not fit a schema — how a `/` command expands, why a mode should leave `tools`
 * out, when a new file becomes visible — belongs to the `pilot` skill, which is read on demand.
 */

const commandsDir = () => join(homedir(), '.agents', 'commands')

/** Every key settings.json may hold, in the order the key map declares them. */
const settingKeyList: readonly string[] = Object.values(settingsKeys).flatMap((group) =>
  Object.values(group),
)

/** A setting ends up in a request or in the prompt, so one this big is a mistake, not a preference. */
const valueSizeLimit = 20_000

/** Keys the conversation froze when it started: they reach the next one, not the next message. */
const frozenSettingKeys: ReadonlySet<string> = new Set([
  settingsKeys.prompt.custom,
  settingsKeys.tools.toggles,
  settingsKeys.tools.lazy,
  settingsKeys.instructions.files,
  settingsKeys.skills.files,
])

/**
 * Where a command or mode file goes. Names are user-facing — `review:pr` or `team/review` both name
 * a file below the base folder — so they are cleaned here rather than trusted as a path.
 */
const fileOf = (base: string, rawName: string, suffix: string) => {
  const trimmed = rawName.trim()
  const bare = trimmed.toLowerCase().endsWith(suffix) ? trimmed.slice(0, -suffix.length) : trimmed
  const segments = bare
    .replace(/\\/g, '/')
    .replace(/:/g, '/')
    .split('/')
    .filter((segment) => segment.length > 0)

  const usable = segments.every(
    (segment) =>
      segment !== '.' && segment !== '..' && !/[*?"<>|]/.test(segment) && !/\p{Cc}/u.test(segment),
  )

  if (!segments.length || segments.length > 4 || !usable) {
    throw new Error(
      `"${rawName}" cannot be used as a name: use letters, digits, dots and dashes, ":" for a namespace, at most four levels.`,
    )
  }

  const leaf = segments.at(-1) ?? ''

  return join(base, ...segments.slice(0, -1), `${leaf}${suffix}`)
}

/** JSON is a subset of YAML, so a quoted scalar is the escaping-free way to write one. */
const frontmatterOf = (fields: Record<string, string | readonly string[] | undefined>) => {
  const lines = Object.entries(fields)
    .filter(([, value]) => value !== undefined)
    .map(([key, value]) =>
      Array.isArray(value) ? `${key}: [${value.join(', ')}]` : `${key}: ${JSON.stringify(value)}`,
    )

  return ['---', ...lines, '---', ''].join('\n')
}

const labelOf = (file: string, suffix: string) => basename(file).slice(0, -suffix.length)

const fileTextOf = (fields: Record<string, string | readonly string[] | undefined>, body: string) =>
  `${frontmatterOf(fields)}\n${body.trim()}\n`

const settingsText = () => {
  const current = readSettings() as Record<string, unknown>
  const values = Object.fromEntries(
    settingKeyList
      .filter((key) => key in current)
      .map((key) => [key, current[key] as SettingsValue]),
  )

  return [
    'Every key settings.set accepts, in catalog order:',
    settingKeyList.join(', '),
    '',
    'The ones that currently have a value (an absent key is at its default):',
    JSON.stringify(values, null, 2),
  ].join('\n')
}

const appliesNote = (key: string) =>
  frozenSettingKeys.has(key)
    ? 'It applies to the prompt and tool list of a new conversation; this one keeps what it started with.'
    : 'It applies from the next message.'

const setSetting = (key: string | undefined, value: unknown) => {
  if (!key) {
    throw new Error(
      'settings.set needs key. Call app_config with action "settings.get" for the list.',
    )
  }

  if (!settingKeyList.includes(key)) {
    throw new Error(
      `"${key}" is not a settings key. Call app_config with action "settings.get" for the list.`,
    )
  }

  if (value === undefined) {
    throw new Error(`settings.set needs value: what "${key}" should become.`)
  }

  const stored = asSettingValue(value, key)
  const size = JSON.stringify(stored)?.length ?? 0

  if (size > valueSizeLimit) {
    throw new Error(`The value for "${key}" is ${size} characters; ${valueSizeLimit} is the limit.`)
  }

  applySettingsPatch({ [key]: stored } as SettingsPatch)

  return `Set "${key}". ${appliesNote(key)}`
}

const hidden = '<hidden>'

const maskedMap = (values: Record<string, string>) =>
  Object.fromEntries(Object.keys(values).map((key) => [key, hidden]))

const maskedConfig = (config: McpServerConfig): Record<string, unknown> => ({
  ...config,
  ...(config.env ? { env: maskedMap(config.env) } : {}),
  ...(config.headers ? { headers: maskedMap(config.headers) } : {}),
})

const mcpListText = () => {
  const state = mcpSnapshot()

  if (state.error) {
    return `mcp-servers.json could not be read: ${state.error}`
  }

  if (!state.servers.length) {
    return 'No MCP servers are configured. Add one with action "mcp.save": it needs a name and a server with either command (stdio) or url (http).'
  }

  return JSON.stringify(
    state.servers.map((server) => ({
      id: server.id,
      status: server.status,
      tools: server.toolCount,
      ...(server.error ? { error: server.error } : {}),
      config: maskedConfig(server.config),
    })),
    null,
    2,
  )
}

const saveServer = async (
  name: string | undefined,
  previousName: string | undefined,
  config: Partial<McpServerConfig> | undefined,
) => {
  if (!name) {
    throw new Error('mcp.save needs name: the server id, which is also its tool-name prefix.')
  }

  if (!config) {
    throw new Error('mcp.save needs server: the command (stdio) or url (http) to connect to.')
  }

  const provided = Object.fromEntries(
    Object.entries(config).filter(([, value]) => value !== undefined && value !== null),
  )
  const previous = readMcpServers().find((server) => server.id === name)
  // A save that names no transport only changes what it does name: `mcp.list` masks env values, so
  // an echoed entry must not replace a real token with "<hidden>", and a rename must keep its args
  const merged =
    previous && !('command' in provided) && !('url' in provided)
      ? { ...previous, ...provided }
      : provided

  await applyMcpServer(
    parseMcpServerDraft({
      id: name,
      config: merged,
      ...(previousName ? { previousId: previousName } : {}),
    }),
  )

  return `Saved MCP server "${name}" and started connecting. The tools it provides reach the model in a new conversation, because this one froze its tool list on the first message.`
}

const removeServer = async (name: string | undefined) => {
  if (!name) {
    throw new Error('mcp.delete needs name: the server id. Use action "mcp.list" for the ids.')
  }

  if (!readMcpServers().some((server) => server.id === name)) {
    return `There is no MCP server called "${name}". Use action "mcp.list" for the ids.`
  }

  await removeMcpServer(name)

  return `Removed MCP server "${name}" and stopped its process.`
}

const saveFile = (
  file: string,
  fields: Record<string, string | readonly string[] | undefined>,
  body: string | undefined,
  what: string,
) => {
  const text = body?.trim()

  if (!text) {
    throw new Error(`${what} needs content: the markdown body, which is what the file stands for.`)
  }

  const existed = existsSync(file)
  writeTextAtomically(file, fileTextOf(fields, text))

  return existed ? `Replaced ${file}.` : `Created ${file}.`
}

const removeFile = (file: string) => {
  if (!existsSync(file)) {
    return `Nothing to delete: ${file} does not exist.`
  }

  rmSync(file, { force: true })

  return `Deleted ${file}.`
}

/** A rename is a save under the new name plus a delete of the old one, in that order. */
const renamedAway = (
  base: string,
  previousName: string | undefined,
  suffix: string,
  kept: string,
) => {
  if (!previousName) {
    return ''
  }

  const previous = fileOf(base, previousName, suffix)

  if (previous === kept || !existsSync(previous)) {
    return ''
  }

  rmSync(previous, { force: true })

  return ` Removed the old ${previous}.`
}

const serverSchema = z.object({
  type: z
    .enum(['stdio', 'http', 'sse'])
    .optional()
    .describe(
      'Transport. Inferred from url when omitted: a url means http, a command means stdio.',
    ),
  command: z.string().optional().describe('stdio: the executable to spawn, e.g. "npx".'),
  args: z.array(z.string()).optional().describe('stdio: the arguments for that executable.'),
  env: z
    .record(z.string(), z.string())
    .optional()
    .describe('stdio: environment variables. Values are never echoed back by mcp.list.'),
  cwd: z.string().optional().describe('stdio: the directory the process runs in.'),
  url: z
    .string()
    .optional()
    .describe('http or sse: the endpoint, starting with http:// or https://.'),
  headers: z
    .record(z.string(), z.string())
    .optional()
    .describe('http or sse: request headers, usually an Authorization token.'),
  disabled: z
    .boolean()
    .optional()
    .describe('Parks the server: it stays configured but is not connected and offers no tools.'),
})

const appConfigSchema = z.object({
  action: z
    .enum(appConfigActions)
    .describe(
      "What to do. settings.get/set: one of Pilot's own settings. command.save/delete: a `/name` command — a message the composer sends on the user's behalf. mode.save/delete: a chat mode — instructions the whole conversation runs under, picked next to the composer. mcp.list/save/delete: one MCP server.",
    ),
  key: z.string().optional().describe('settings.set: the key to write, e.g. "chat.defaultModel".'),
  value: z
    .unknown()
    .optional()
    .describe(
      'settings.set: the new value. Strings, numbers, booleans, arrays and objects are accepted.',
    ),
  name: z
    .string()
    .optional()
    .describe(
      'command/mode: the name to save or delete, e.g. "review" or "review:pr" for a namespace. mcp: the server id.',
    ),
  previousName: z
    .string()
    .optional()
    .describe(
      'Rename: the name the entry has now. The old file or key is removed in the same call.',
    ),
  description: z
    .string()
    .optional()
    .describe('command/mode: one line, shown in the / menu or the mode picker.'),
  content: z
    .string()
    .optional()
    .describe(
      'command/mode: the markdown body — the message a command expands to, or the instructions a mode runs under. A command body may take arguments: `$1` and `$2` are positional, `$ARGUMENTS` or `$@` is all of them, `${2:-fallback}` supplies a default when one is missing, `${@:2}` and `${@:2:3}` are slices. Write them where the arguments belong, e.g. "Review the changes described by $ARGUMENTS".',
    ),
  tools: z
    .array(z.string())
    .optional()
    .describe(
      'mode: the tools the mode allows. Omit to allow every tool; a name Pilot does not know is dropped.',
    ),
  server: serverSchema
    .optional()
    .describe('mcp.save: the server configuration. A field you leave out keeps its stored value.'),
})

const resultOf = (text: string) => ({ content: [{ type: 'text' as const, text }], details: {} })

export const appConfigModule = defineTool({
  name: appConfigName,
  label: 'Configure Pilot',
  description: [
    "Change Pilot's own configuration: settings, slash commands, chat modes and MCP servers.",
    'A command is a message the user sends by typing `/name`, so it can carry arguments; a mode is an instruction set the conversation runs under, picked next to the composer.',
    'Read first with settings.get or mcp.list, then save or delete one entry.',
    'Use it instead of editing mcp-servers.json, settings.json or a file under ~/.agents by hand:',
    'it validates the entry, keeps the stored secrets masked, and reconnects an MCP server after a change.',
  ].join(' '),
  group: 'app',
  // Loadable on demand rather than declared in every request; the settings page can turn it off
  core: false,
  guideline:
    "Pilot's own settings, slash commands, chat modes and MCP servers are changed with app_config, never by editing its configuration files by hand.",
  schema: appConfigSchema,
  execute: async (params) => {
    switch (params.action) {
      case 'settings.get':
        return resultOf(settingsText())

      case 'settings.set':
        return resultOf(setSetting(params.key, params.value))

      case 'command.save': {
        if (!params.name) {
          throw new Error('command.save needs name, e.g. "review" or "review:pr".')
        }

        const file = fileOf(commandsDir(), params.name, '.md')
        const written = saveFile(
          file,
          { name: labelOf(file, '.md'), description: params.description },
          params.content,
          'command.save',
        )
        const renamed = renamedAway(commandsDir(), params.previousName, '.md', file)

        return resultOf(
          `${written}${renamed} It appears in the / menu after the conversation is reopened or the workspace is switched.`,
        )
      }

      case 'command.delete': {
        if (!params.name) {
          throw new Error('command.delete needs name.')
        }

        return resultOf(removeFile(fileOf(commandsDir(), params.name, '.md')))
      }

      case 'mode.save': {
        if (!params.name) {
          throw new Error('mode.save needs name, e.g. "reviewer" or "team/reviewer".')
        }

        const file = fileOf(chatModesDir(), params.name, '.mode.md')
        const written = saveFile(
          file,
          {
            name: labelOf(file, '.mode.md'),
            description: params.description,
            tools: params.tools?.length ? params.tools : undefined,
          },
          params.content,
          'mode.save',
        )
        const renamed = renamedAway(chatModesDir(), params.previousName, '.mode.md', file)

        return resultOf(
          `${written}${renamed} It appears in the mode picker after the window loses and regains focus, or in a new conversation.`,
        )
      }

      case 'mode.delete': {
        if (!params.name) {
          throw new Error('mode.delete needs name.')
        }

        return resultOf(removeFile(fileOf(chatModesDir(), params.name, '.mode.md')))
      }

      case 'mcp.list':
        return resultOf(mcpListText())

      case 'mcp.save':
        return resultOf(await saveServer(params.name, params.previousName, params.server))

      case 'mcp.delete':
        return resultOf(await removeServer(params.name))
    }
  },
})
