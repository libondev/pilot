import type { AgentRow } from '../../../shared/agents/profile.js'
import type { ChatModelRef } from '../../../shared/chat/chat.js'
import type { NamedRoot } from '../../../shared/chat/workspace-labels.js'
import type { McpServerConfig } from '../../../shared/mcp/mcp-schema.js'
import type { SettingsPatch, SettingsValue } from '../../../shared/settings/settings-schema.js'
import type { SettingsWorkspace } from '../../../shared/settings/workspaces.js'
import type { SquadRow } from '../../../shared/squads/squad.js'
import { existsSync, rmSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'
import * as z from 'zod'
import { agentScopes, agentToolModeValues, isAgentId } from '../../../shared/agents/profile.js'
import { validateCompactionConfig } from '../../../shared/chat/chat-budget.js'
import { chatEffortLevels, modelValueOf, parseModelValue } from '../../../shared/chat/chat.js'
import { toPosixPath } from '../../../shared/core/path-text.js'
import { parseMcpServerDraft } from '../../../shared/mcp/mcp-schema.js'
import { readMcpServers } from '../../../shared/mcp/mcp-servers.js'
import { settingsKeys } from '../../../shared/settings/settings-keys.js'
import { defaultSquadMaxWakeups, isSquadId } from '../../../shared/squads/squad.js'
import { writeTextAtomically } from '../../../shared/storage/json-file.js'
import { parseAgentInput } from '../agents-file.js'
import { createAgent, listAgents, removeAgent, saveAgent } from '../agents.js'
import { applyMcpServer, removeMcpServer, snapshot as mcpSnapshot } from '../mcp/manager.js'
import { currentSettings } from '../settings-store.js'
import { writeSettings } from '../settings-write.js'
import { asSettingValue } from '../settings.js'
import { parseSquadInput } from '../squads-file.js'
import { createSquad, listSquads, removeSquad, saveSquad } from '../squads.js'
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
const commandFileOf = (rawName: string) => {
  const suffix = '.md'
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

  return join(commandsDir(), ...segments.slice(0, -1), `${leaf}${suffix}`)
}

/** JSON is a subset of YAML, so a quoted scalar is the escaping-free way to write one. */
const frontmatterOf = (fields: Record<string, string | undefined>) => {
  const lines = Object.entries(fields)
    .filter(([, value]) => value !== undefined)
    .map(([key, value]) => `${key}: ${JSON.stringify(value)}`)

  return ['---', ...lines, '---', ''].join('\n')
}

const commandLabelOf = (file: string) => basename(file).slice(0, -'.md'.length)

const fileTextOf = (fields: Record<string, string | undefined>, body: string) =>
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

const saveCommandFile = (
  file: string,
  fields: Record<string, string | undefined>,
  body: string | undefined,
) => {
  const text = body?.trim()

  if (!text) {
    throw new Error(
      'command.save needs content: the markdown body, which is what the file stands for.',
    )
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
const renamedAway = (previousName: string | undefined, kept: string) => {
  if (!previousName) {
    return ''
  }

  const previous = commandFileOf(previousName)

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

const agentSchema = z.object({
  name: z
    .string()
    .optional()
    .describe('Display name, at most 120 characters. Required when creating.'),
  description: z
    .string()
    .optional()
    .describe('One line shown in the agent picker, at most 500 characters.'),
  prompt: z
    .string()
    .optional()
    .describe('The agent body, its instructions, at most 20,000 characters.'),
  model: z
    .string()
    .nullable()
    .optional()
    .describe('Model to run with as "providerId/modelId", or null for the default.'),
  effort: z
    .enum(chatEffortLevels)
    .nullable()
    .optional()
    .describe('Thinking level, or null for the default.'),
  tools: z
    .union([z.array(z.string()), z.record(z.string(), z.enum(agentToolModeValues))])
    .optional()
    .describe(
      'Tools this agent may use: a list, where each inherits the global mode, or a map of tool name to inherit, always, lazy or off. A tool not named is off.',
    ),
  skills: z
    .object({ scope: z.enum(agentScopes).optional(), names: z.array(z.string()).optional() })
    .optional()
    .describe('inherit reads the skill catalogs; isolated limits this agent to names.'),
  instructions: z
    .object({ scope: z.enum(agentScopes).optional() })
    .optional()
    .describe('inherit reads the usual instruction files; isolated sends only this agent body.'),
})

const squadMemberSchema = z.union([
  z.string(),
  z
    .object({
      agent: z.string(),
      role: z.string().optional(),
      model: z.string().nullable().optional(),
      effort: z.enum(chatEffortLevels).nullable().optional(),
    })
    .describe(
      'agent: the agent id; role: one line on what it does; model: optional provider/model override; effort: optional thinking effort override.',
    ),
])

const squadSchema = z.object({
  name: z
    .string()
    .optional()
    .describe('Display name, at most 120 characters. Required when creating.'),
  description: z
    .string()
    .optional()
    .describe('One line shown in the squad picker, at most 500 characters.'),
  prompt: z
    .string()
    .optional()
    .describe('The squad body, its coordination instructions, at most 20,000 characters.'),
  leaderId: z
    .string()
    .nullable()
    .optional()
    .describe('Agent id leading the squad, or null for the default leader.'),
  leaderModel: z
    .string()
    .nullable()
    .optional()
    .describe('Optional provider/model override for the squad leader, or null to inherit.'),
  leaderEffort: z
    .enum(chatEffortLevels)
    .nullable()
    .optional()
    .describe('Optional thinking effort override for the squad leader, or null to inherit.'),
  members: z
    .array(squadMemberSchema)
    .optional()
    .describe(
      'The other agents: a list of agent ids, or { agent, role, model?, effort? } entries.',
    ),
  peerCommunication: z
    .boolean()
    .optional()
    .describe('Whether members may wake each other with @mentions (default true).'),
  maxWakeups: z
    .number()
    .optional()
    .describe('How many member wakeups one turn may spend, 0 to 50 (default 12).'),
})

type AgentInput = z.infer<typeof agentSchema>
type SquadInput = z.infer<typeof squadSchema>

const agentSummary = (row: AgentRow) => ({
  id: row.id,
  name: row.name,
  description: row.description,
  model: modelValueOf(row.model) || null,
  effort: row.effort,
  tools: row.profile.tools,
  skills: { scope: row.profile.skillScope, names: row.profile.skillNames },
  instructions: { scope: row.profile.instructionScope },
  source: row.source,
  writable: row.writable,
  path: row.path,
  ...(row.shadowedBy ? { shadowedBy: row.shadowedBy } : {}),
  ...(row.error ? { error: row.error } : {}),
})

const squadSummary = (row: SquadRow) => ({
  id: row.id,
  name: row.name,
  description: row.description,
  leaderId: row.leaderId,
  ...(row.leaderModel !== undefined
    ? { leaderModel: row.leaderModel ? modelValueOf(row.leaderModel) : null }
    : {}),
  ...(row.leaderEffort !== undefined ? { leaderEffort: row.leaderEffort } : {}),
  members: row.members.map((member) => ({
    agentId: member.agentId,
    role: member.role,
    ...(member.model !== undefined
      ? { model: member.model ? modelValueOf(member.model) : null }
      : {}),
    ...(member.effort !== undefined ? { effort: member.effort } : {}),
  })),
  peerCommunication: row.peerCommunication,
  maxWakeups: row.maxWakeups,
  source: row.source,
  writable: row.writable,
  path: row.path,
  ...(row.shadowedBy ? { shadowedBy: row.shadowedBy } : {}),
  ...(row.error ? { error: row.error } : {}),
})

const workspacesOfRoots = (roots: readonly NamedRoot[] | undefined): SettingsWorkspace[] =>
  roots?.length
    ? [
        {
          id: 'workspace',
          name: 'Workspace',
          roots: roots.map((root) => root.path),
          locations: roots.map((root) => ({ connectionId: root.connectionId, path: root.path })),
        },
      ]
    : []

const agentListText = async (roots?: readonly NamedRoot[]) => {
  const rows = await listAgents(workspacesOfRoots(roots))

  if (!rows.length) {
    return 'No agents are configured. Add a global one with action "agent.save": it needs id and agent, with agent.name on a create.'
  }

  return JSON.stringify(rows.map(agentSummary), null, 2)
}

const squadListText = async (roots?: readonly NamedRoot[]) => {
  const rows = await listSquads(workspacesOfRoots(roots))

  if (!rows.length) {
    return 'No squads are configured. Add a global one with action "squad.save": it needs id and squad, with squad.name on a create.'
  }

  return JSON.stringify(rows.map(squadSummary), null, 2)
}

const entryId = (
  raw: string | undefined,
  action: string,
  valid: (value: unknown) => value is string,
) => {
  const id = raw?.trim()

  if (!id) {
    throw new Error(`${action} needs id: the entry id.`)
  }

  if (!valid(id)) {
    throw new Error(
      `"${raw}" cannot be used as an id: use letters, digits, underscores and dashes, at most 64 characters.`,
    )
  }

  return id
}

/** An undefined field on an update keeps the stored value; an explicit null clears it. */
const keepOr = <T>(next: T | undefined, previous: T): T => (next === undefined ? previous : next)

const modelOf = (value: string | null | undefined, fallback: ChatModelRef | null) => {
  if (value === undefined) {
    return fallback
  }

  if (value === null) {
    return null
  }

  const parsed = parseModelValue(value)

  if (!parsed) {
    throw new Error(`"${value}" is not a model reference: use "providerId/modelId" or null.`)
  }

  return parsed
}

const saveAgentEntry = async (idText: string | undefined, input: AgentInput | undefined) => {
  const id = entryId(idText, 'agent.save', isAgentId)

  if (!input) {
    throw new Error('agent.save needs agent: the agent fields to set.')
  }

  const rows = await listAgents([])
  const existing = rows.find((row) => row.source === 'global' && row.id === id)
  const base = existing && !existing.error ? existing : null

  if (!base && !input.name?.trim()) {
    throw new Error('agent.save needs agent.name: the display name of a new agent.')
  }

  const value = parseAgentInput(
    {
      id,
      name: input.name ?? base?.name,
      description: input.description ?? base?.description,
      prompt: input.prompt ?? base?.prompt,
      model: modelOf(input.model, base?.model ?? null),
      effort: keepOr(input.effort, base?.effort ?? null),
      profile: {
        tools: input.tools ?? base?.profile.tools,
        skillScope: input.skills?.scope ?? base?.profile.skillScope ?? 'inherit',
        skillNames: input.skills?.names ?? base?.profile.skillNames ?? [],
        instructionScope: input.instructions?.scope ?? base?.profile.instructionScope ?? 'inherit',
      },
    },
    existing?.path ?? '',
  )
  const row = existing ? await saveAgent(existing.path, value) : await createAgent(value, null)
  const shadows = !existing && rows.some((entry) => entry.source === 'builtin' && entry.id === id)

  return `${existing ? 'Updated' : 'Created'} agent "${row.id}" (${row.name}) at ${row.path}.${shadows ? ` It shadows the built-in agent with the same id.` : ''}`
}

const deleteAgentEntry = async (idText: string | undefined) => {
  const id = entryId(idText, 'agent.delete', isAgentId)
  const rows = await listAgents([])
  const existing = rows.find((row) => row.source === 'global' && row.id === id)

  if (!existing) {
    return `There is no global agent called "${id}". Use action "agent.list" for the ids.`
  }

  await removeAgent(existing.path)

  return `Deleted agent "${id}".`
}

const saveSquadEntry = async (idText: string | undefined, input: SquadInput | undefined) => {
  const id = entryId(idText, 'squad.save', isSquadId)

  if (!input) {
    throw new Error('squad.save needs squad: the squad fields to set.')
  }

  const rows = await listSquads([])
  const existing = rows.find((row) => row.source === 'global' && row.id === id)
  const base = existing && !existing.error ? existing : null

  if (!base && !input.name?.trim()) {
    throw new Error('squad.save needs squad.name: the display name of a new squad.')
  }

  if (input.leaderModel && !parseModelValue(input.leaderModel)) {
    throw new Error(
      `squad.save leaderModel "${input.leaderModel}" must be "provider/model", or null to clear it.`,
    )
  }

  const members =
    input.members !== undefined
      ? input.members.map((entry) => {
          if (typeof entry !== 'string' && entry.model && !parseModelValue(entry.model)) {
            throw new Error(
              `squad.save member "${entry.agent}" model "${entry.model}" must be "provider/model", or null to clear it.`,
            )
          }

          return entry
        })
      : (base?.members.map((member) => ({
          agent: member.agentId,
          role: member.role,
          ...(member.model !== undefined
            ? { model: member.model ? modelValueOf(member.model) : null }
            : {}),
          ...(member.effort !== undefined ? { effort: member.effort } : {}),
        })) ?? [])
  let fallbackLeaderModel: string | null | undefined

  if (base?.leaderModel !== undefined) {
    fallbackLeaderModel = base.leaderModel ? modelValueOf(base.leaderModel) : null
  }

  const leaderModel = keepOr(input.leaderModel, fallbackLeaderModel)
  const leaderEffort = keepOr(input.leaderEffort, base?.leaderEffort)
  const value = parseSquadInput(
    {
      id,
      name: input.name ?? base?.name,
      description: input.description ?? base?.description,
      prompt: input.prompt ?? base?.prompt,
      leaderId: keepOr(input.leaderId, base?.leaderId ?? null),
      ...(leaderModel !== undefined ? { leaderModel } : {}),
      ...(leaderEffort !== undefined ? { leaderEffort } : {}),
      members,
      peerCommunication: keepOr(input.peerCommunication, base?.peerCommunication ?? true),
      maxWakeups: keepOr(input.maxWakeups, base?.maxWakeups ?? defaultSquadMaxWakeups),
    },
    existing?.path ?? '',
  )
  const row = existing ? await saveSquad(existing.path, value) : await createSquad(value, null)
  const shadows = !existing && rows.some((entry) => entry.source === 'builtin' && entry.id === id)

  return `${existing ? 'Updated' : 'Created'} squad "${row.id}" (${row.name}) at ${row.path}.${shadows ? ` It shadows the built-in squad with the same id.` : ''}`
}

const deleteSquadEntry = async (idText: string | undefined) => {
  const id = entryId(idText, 'squad.delete', isSquadId)
  const rows = await listSquads([])
  const existing = rows.find((row) => row.source === 'global' && row.id === id)

  if (!existing) {
    return `There is no global squad called "${id}". Use action "squad.list" for the ids.`
  }

  await removeSquad(existing.path)

  return `Deleted squad "${id}".`
}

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
      "What to do. settings.get/set: one of Pilot's own settings. command.save/delete: a `/name` command — a message the composer sends on the user's behalf. mcp.list/save/delete: one MCP server. agent.list/save/delete: a global agent under ~/.agents/agents. squad.list/save/delete: a global squad under ~/.agents/squads.",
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
  id: z
    .string()
    .optional()
    .describe(
      'agent/squad: the entry id, letters, digits, underscores and dashes. On save, an existing global entry with this id is updated and a missing one is created; on delete, the global entry with this id is removed.',
    ),
  agent: agentSchema
    .optional()
    .describe(
      'agent.save: the agent fields to set. A field you leave out keeps its stored value on an update and starts empty on a create.',
    ),
  squad: squadSchema
    .optional()
    .describe(
      'squad.save: the squad fields to set. A field you leave out keeps its stored value on an update and starts empty on a create.',
    ),
})

export const pilotConfigModule = defineTool({
  name: pilotConfigName,
  label: 'Configure Pilot',
  description: [
    "Change Pilot's own configuration: settings, slash commands, MCP servers, agents and squads.",
    'A command is a message the user sends by typing `/name`, so it can carry arguments.',
    'An agent or squad saved here is a global file under ~/.agents; workspace ones are written with the file tools.',
    'Read first with settings.get, mcp.list, agent.list or squad.list, then save or delete one entry.',
    'Use it instead of editing mcp-servers.json, settings.json or a file under ~/.agents by hand:',
    'it validates the entry, keeps the stored secrets masked, and reconnects an MCP server after a change.',
  ].join(' '),
  group: 'app',
  // On demand: configuring Pilot is rare, and the identity block already names pilot_config
  schema: pilotConfigSchema,
  execute: async (params, host) => {
    switch (params.action) {
      case 'settings.get':
        return textResult(settingsText())

      case 'settings.set':
        return textResult(setSetting(params.key, params.value))

      case 'command.save': {
        if (!params.name) {
          throw new Error('command.save needs name, e.g. "review" or "review:pr".')
        }

        const file = commandFileOf(params.name)
        const written = saveCommandFile(
          file,
          { name: commandLabelOf(file), description: params.description },
          params.content,
        )
        const renamed = renamedAway(params.previousName, file)

        return textResult(
          `${written}${renamed} It appears in the / menu after the conversation is reopened or the workspace is switched.`,
        )
      }

      case 'command.delete': {
        if (!params.name) {
          throw new Error('command.delete needs name.')
        }

        return textResult(removeFile(commandFileOf(params.name)))
      }

      case 'mcp.list':
        return textResult(mcpListText())

      case 'mcp.save':
        return textResult(await saveServer(params.name, params.previousName, params.server))

      case 'mcp.delete':
        return textResult(await removeServer(params.name))

      case 'agent.list':
        return textResult(await agentListText(host?.roots))

      case 'agent.save':
        return textResult(await saveAgentEntry(params.id, params.agent))

      case 'agent.delete':
        return textResult(await deleteAgentEntry(params.id))

      case 'squad.list':
        return textResult(await squadListText(host?.roots))

      case 'squad.save':
        return textResult(await saveSquadEntry(params.id, params.squad))

      case 'squad.delete':
        return textResult(await deleteSquadEntry(params.id))
    }
  },
})
