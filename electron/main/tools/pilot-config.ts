import type { McpServerConfig } from '../../../shared/mcp/mcp-schema.js'
import type { SettingsPatch, SettingsValue } from '../../../shared/settings/settings-schema.js'
import { existsSync, rmSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'
import * as z from 'zod'
import { validateCompactionConfig } from '../../../shared/chat/chat-budget.js'
import { toPosixPath } from '../../../shared/core/path-text.js'
import { parseMcpServerDraft } from '../../../shared/mcp/mcp-schema.js'
import { readMcpServers } from '../../../shared/mcp/mcp-servers.js'
import { settingsKeys } from '../../../shared/settings/settings-keys.js'
import { writeTextAtomically } from '../../../shared/storage/json-file.js'
import { applyMcpServer, removeMcpServer, snapshot as mcpSnapshot } from '../mcp/manager.js'
import { currentSettings } from '../settings-store.js'
import { writeSettings } from '../settings-write.js'
import { asSettingValue } from '../settings.js'
import { defineTool, textResult } from './define.js'
import { pilotConfigActions, pilotConfigName } from './types.js'

/**
 * The one tool that changes Pilot from inside Pilot. The tool exists because a config write has
 * requirements a plain `write` cannot meet: settings go through the key whitelist and the atomic patch
 * writer, an MCP save reconnects and clears a renamed id's toggles, and a command is a frontmatter
 * file whose parse failure is otherwise silent. How a `/` command expands belongs to the `customizations` skill.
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
  settingsKeys.instructions.files,
  settingsKeys.skills.files,
])

/** Where a command file goes. Names are user-facing, so they are cleaned rather than trusted as a path. */
const fileOf = (base: string, rawName: string, suffix: string) => {
  const trimmed = rawName.trim()
  const bare = trimmed.toLowerCase().endsWith(suffix) ? trimmed.slice(0, -suffix.length) : trimmed
  const segments = toPosixPath(bare)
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
  const current = currentSettings() as Record<string, unknown>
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
      'settings.set needs key. Call pilot_config with action "settings.get" for the list.',
    )
  }

  if (!settingKeyList.includes(key)) {
    throw new Error(
      `"${key}" is not a settings key. Call pilot_config with action "settings.get" for the list.`,
    )
  }

  if (value === undefined) {
    throw new Error(`settings.set needs value: what "${key}" should become.`)
  }

  const stored = asSettingValue(value, key)

  if (key === settingsKeys.chat.compaction && stored !== null) {
    validateCompactionConfig(stored)
  }

  const size = JSON.stringify(stored)?.length ?? 0

  if (size > valueSizeLimit) {
    throw new Error(`The value for "${key}" is ${size} characters; ${valueSizeLimit} is the limit.`)
  }

  writeSettings({ [key]: stored } as SettingsPatch)

  return value === null
    ? `Removed "${key}" from settings.json; it falls back to its default.`
    : `Set "${key}". ${appliesNote(key)}`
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

const unmaskMap = (
  provided: Record<string, string> | undefined,
  previous: Record<string, string> | undefined,
) => {
  if (!provided) {
    return previous
  }

  return Object.fromEntries(
    Object.entries(provided).map(([key, value]) => [
      key,
      value === hidden && previous && key in previous ? previous[key]! : value,
    ]),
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
  ) as Partial<McpServerConfig>
  const lookupId = previousName ?? name
  const previous = readMcpServers().find((server) => server.id === lookupId)
  // Keep masked secrets and omitted fields on partial updates or renames.
  const base =
    previous && !('command' in provided) && !('url' in provided)
      ? { ...previous, ...provided }
      : provided
  const env = unmaskMap(base.env, previous?.env)
  const headers = unmaskMap(base.headers, previous?.headers)
  const merged = {
    ...base,
    ...(env ? { env } : {}),
    ...(headers ? { headers } : {}),
  }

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
    .enum(['stdio', 'http'])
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
  url: z.string().optional().describe('http: the endpoint, starting with http:// or https://.'),
  headers: z
    .record(z.string(), z.string())
    .optional()
    .describe('http: request headers, usually an Authorization token.'),
  disabled: z
    .boolean()
    .optional()
    .describe('Parks the server: it stays configured but is not connected and offers no tools.'),
})

/**
 * A JSON value a settings key can hold. Written out rather than `z.unknown()`: that converts to `{}`,
 * which a provider reads as a plain string, so an array or an object arrived as its JSON text.
 */
const settingValueSchema = z.union([
  z.string(),
  z.number(),
  z.boolean(),
  z.null(),
  z.array(z.unknown()),
  z.record(z.string(), z.unknown()),
])

const pilotConfigSchema = z.object({
  action: z
    .enum(pilotConfigActions)
    .describe(
      "What to do. settings.get/set: one of Pilot's own settings. command.save/delete: a `/name` command — a message the composer sends on the user's behalf. mcp.list/save/delete: one MCP server.",
    ),
  key: z.string().optional().describe('settings.set: the key to write, e.g. "chat.defaultModel".'),
  value: settingValueSchema
    .optional()
    .describe(
      'settings.set: the new value. Strings, numbers, booleans, arrays and objects are accepted; null removes the key from settings.json.',
    ),
  name: z
    .string()
    .optional()
    .describe(
      'command: the name to save or delete, e.g. "review" or "review:pr" for a namespace. mcp: the server id.',
    ),
  previousName: z
    .string()
    .optional()
    .describe(
      'Rename: the name the entry has now. The old file or key is removed in the same call.',
    ),
  description: z.string().optional().describe('command: one line, shown in the / menu.'),
  content: z
    .string()
    .optional()
    .describe(
      'command: the markdown body — the message a command expands to. It may take arguments: `$1` and `$2` are positional, `$ARGUMENTS` or `$@` is all of them, `${2:-fallback}` supplies a default when one is missing, `${@:2}` and `${@:2:3}` are slices. Write them where the arguments belong, e.g. "Review the changes described by $ARGUMENTS".',
    ),
  server: serverSchema
    .optional()
    .describe('mcp.save: the server configuration. A field you leave out keeps its stored value.'),
})

export const pilotConfigModule = defineTool({
  name: pilotConfigName,
  label: 'Configure Pilot',
  description: [
    "Change Pilot's own configuration: settings, slash commands and MCP servers.",
    'A command is a message the user sends by typing `/name`, so it can carry arguments.',
    'Read first with settings.get or mcp.list, then save or delete one entry.',
    'Use it instead of editing mcp-servers.json, settings.json or a file under ~/.agents by hand:',
    'it validates the entry, keeps the stored secrets masked, and reconnects an MCP server after a change.',
  ].join(' '),
  group: 'app',
  // On demand: configuring Pilot is rare, and the identity block already names pilot_config
  schema: pilotConfigSchema,
  execute: async (params) => {
    switch (params.action) {
      case 'settings.get':
        return textResult(settingsText())

      case 'settings.set':
        return textResult(setSetting(params.key, params.value))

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

        return textResult(
          `${written}${renamed} It appears in the / menu after the conversation is reopened or the workspace is switched.`,
        )
      }

      case 'command.delete': {
        if (!params.name) {
          throw new Error('command.delete needs name.')
        }

        return textResult(removeFile(fileOf(commandsDir(), params.name, '.md')))
      }

      case 'mcp.list':
        return textResult(mcpListText())

      case 'mcp.save':
        return textResult(await saveServer(params.name, params.previousName, params.server))

      case 'mcp.delete':
        return textResult(await removeServer(params.name))
    }
  },
})
