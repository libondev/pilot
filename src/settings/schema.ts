import type { CompactionConfig } from '../../shared/chat/chat-budget.js'
import type { ChatEffortLevel } from '../../shared/chat/chat.js'
import type {
  Settings,
  SettingsPatch,
  SettingsValue,
} from '../../shared/settings/settings-schema.js'
import { isNil } from 'pxd/utils/is'
import { z } from 'zod'
import {
  agentPromptLimit,
  agentScopes,
  agentToolModeValues,
  parseStoredAgentOverrides,
} from '../../shared/agents/profile.js'
import { parseCompactionConfig } from '../../shared/chat/chat-budget.js'
import {
  chatAfterFailedRunPolicies,
  chatEffortLevels,
  chatQueueDrainModes,
  chatThinkingLevels,
  isChatEffortLevel,
  isChatThinkingLevel,
} from '../../shared/chat/chat.js'
import { approvalModes, defaultApprovalMode } from '../../shared/settings/approval-mode.js'
import { approvalRulesCodec } from '../../shared/settings/approvals.js'
import { pathSourceCodec } from '../../shared/settings/path-source.js'
import { settingsKeys } from '../../shared/settings/settings-keys.js'
import { zoomPercents } from '../../shared/settings/zoom.js'
import { parseStoredSquadOverrides } from '../../shared/squads/squad.js'
import { parseToolModes, toolModes } from '../../shared/tools/tool-catalog.js'
import {
  clampToolConcurrency,
  clampToolLimit,
  toolConcurrencyBounds,
  toolConcurrencyDefault,
  toolLimitBounds,
  toolLimitDefaults,
  type ToolLimit,
} from '../../shared/tools/tool-limits.js'
import {
  defaultWebFetchProvider,
  isWebFetchProvider,
  webFetchProviders,
} from '../../shared/tools/web-fetch.js'
import {
  defaultWebSearchProvider,
  isWebSearchProvider,
  webSearchProviders,
} from '../../shared/tools/web-search.js'
import { SUPPORTED_LOCALES } from '../i18n/locales.js'
import { settingsSections } from './sections.js'

/**
 * One codec owns both directions, so adding a setting is one declaration instead of a parse branch
 * and a write branch.
 */
type SettingDefinition<T> = {
  key: string
  fallback: T
  codec: z.ZodType<T, SettingsValue>
}

const define = <T>(
  key: string,
  codec: z.ZodType<T, SettingsValue>,
  fallback: T,
): SettingDefinition<T> => ({
  key,
  codec,
  fallback,
})

const localeValues = ['system', ...SUPPORTED_LOCALES] as const
const restoreRouteValues = ['home', 'last'] as const

const pixelCodec = z.codec(z.number(), z.number().int().min(0).max(99_999), {
  decode: (value) => Math.round(value),
  encode: (value) => Math.round(value),
})

// A hand-edited or older value falls back to the keyless provider instead of breaking the page
const webSearchProviderCodec = z.codec(z.string(), z.enum(webSearchProviders), {
  decode: (raw) => (isWebSearchProvider(raw) ? raw : defaultWebSearchProvider),
  encode: (value) => value,
})

const webFetchProviderCodec = z.codec(z.string(), z.enum(webFetchProviders), {
  decode: (raw) => (isWebFetchProvider(raw) ? raw : defaultWebFetchProvider),
  encode: (value) => value,
})

// Clamped rather than rejected: the engine clamps the same bounds, so both sides read one number
const countCodec = (limit: ToolLimit) => {
  const { min, max } = toolLimitBounds[limit]

  return z.codec(z.number(), z.number().int().min(min).max(max), {
    decode: (value) => clampToolLimit(value, limit),
    encode: (value) => clampToolLimit(value, limit),
  })
}

// A tool the file names but the registry no longer has is kept: it is the only record of what the
// user chose, and the tool can come back through an MCP server reconnecting
const toolModesCodec = z.codec(
  z.record(z.string(), z.any()),
  z.record(z.string(), z.enum(toolModes)),
  {
    decode: parseToolModes,
    // Copied, so an object taken from reactive state never reaches the IPC clone
    encode: (value) => ({ ...value }),
  },
)

// Empty keeps a side job's own default; a value outside the scale falls back to it rather than breaking the page
const sideEffortCodec = z.codec(z.string(), z.union([z.literal(''), z.enum(chatThinkingLevels)]), {
  decode: (raw) => (isChatThinkingLevel(raw) ? raw : ''),
  encode: (value) => value,
})

const agentOverridesCodec = z.codec(
  z.record(z.string(), z.any()),
  z.record(
    z.string(),
    z.object({
      description: z.string().max(500).optional(),
      model: z.string().max(200).optional(),
      effort: z.union([z.literal(''), z.enum(chatEffortLevels)]).optional(),
      prompt: z.string().max(agentPromptLimit).optional(),
      profile: z
        .object({
          tools: z.record(z.string(), z.enum(agentToolModeValues)).optional(),
          skillScope: z.enum(agentScopes).optional(),
          skillNames: z.array(z.string()).optional(),
          instructionScope: z.enum(agentScopes).optional(),
        })
        .optional(),
    }),
  ),
  {
    decode: parseStoredAgentOverrides,
    encode: (value) => ({ ...value }),
  },
)

const squadOverridesCodec = z.codec(
  z.record(z.string(), z.any()),
  z.record(
    z.string(),
    z.object({
      leaderModel: z.string().max(200).optional(),
      leaderEffort: z.union([z.literal(''), z.enum(chatEffortLevels)]).optional(),
      members: z
        .record(
          z.string(),
          z.object({
            model: z.string().max(200).optional(),
            effort: z.union([z.literal(''), z.enum(chatEffortLevels)]).optional(),
          }),
        )
        .optional(),
    }),
  ),
  {
    decode: parseStoredSquadOverrides,
    encode: (value) => ({ ...value }),
  },
)

// A level belongs to a model, so the file keeps one entry per model and a stale one is dropped alone
const chatEffortsCodec = z.codec(
  z.record(z.string(), z.string()),
  z.record(z.string(), z.enum(chatEffortLevels)),
  {
    decode: (raw) => {
      const efforts: Record<string, ChatEffortLevel> = {}

      for (const [model, level] of Object.entries(raw)) {
        if (isChatEffortLevel(level)) {
          efforts[model] = level
        }
      }

      return efforts
    },
    encode: (value) => ({ ...value }),
  },
)

const compactionConfigSchema = z.object({
  enabled: z.boolean().optional(),
  background: z.boolean().optional(),
})

const compactionConfigCodec = z.codec(z.record(z.string(), z.any()), compactionConfigSchema, {
  decode: (raw) => parseCompactionConfig(raw) ?? {},
  // parseCompactionConfig builds a fresh plain object with no undefined entries or Vue Proxy
  encode: (value) =>
    (parseCompactionConfig(value as CompactionConfig) ?? {}) as Record<string, SettingsValue>,
})

export const settings = {
  locale: define(settingsKeys.language.locale, z.enum(localeValues), 'system'),
  reduceMotion: define(settingsKeys.appearance.reduceMotion, z.boolean(), false),
  restoreRoute: define(settingsKeys.startup.restoreRoute, z.enum(restoreRouteValues), 'last'),
  keepInTray: define(settingsKeys.window.keepInTray, z.boolean(), true),
  preventSleepWhileRunning: define(
    settingsKeys.window.preventSleepWhileRunning,
    z.boolean(),
    false,
  ),
  settingsSection: define(settingsKeys.settings.section, z.enum(settingsSections), 'appearance'),
  sidebarWidth: define(settingsKeys.appearance.sidebarWidth, pixelCodec, 256),
  sidebarCollapsed: define(settingsKeys.appearance.sidebarCollapsed, z.boolean(), false),
  rightPanelWidth: define(settingsKeys.appearance.rightPanelWidth, pixelCodec, 680),
  wrapPreview: define(settingsKeys.appearance.wrapPreview, z.boolean(), false),
  zoom: define(settingsKeys.appearance.zoom, z.literal(zoomPercents), 100),
  // Where a conversation without a folder of its own writes generated files; empty is downloads
  defaultWorkspaceDir: define(settingsKeys.workspace.defaultDir, z.string().max(4096), ''),
  wslDistro: define(settingsKeys.workspace.wslDistro, z.string().max(200), ''),
  wslPath: define(settingsKeys.workspace.wslPath, z.string().max(4096), ''),
  // A CSS font stack typed by the user; empty keeps the stack global.css falls back to
  uiFont: define(settingsKeys.appearance.uiFont, z.string().max(200), ''),
  codeFont: define(settingsKeys.appearance.codeFont, z.string().max(200), ''),
  chatModel: define(settingsKeys.chat.defaultModel, z.string(), ''),
  chatAgent: define(settingsKeys.chat.agent, z.string(), ''),
  chatSquad: define(settingsKeys.chat.squad, z.string(), ''),
  chatEfforts: define(settingsKeys.chat.efforts, chatEffortsCodec, {}),
  modelSwitchWarning: define(settingsKeys.chat.modelSwitchWarning, z.boolean(), true),
  afterFailedRun: define(
    settingsKeys.chat.afterFailedRun,
    z.enum(chatAfterFailedRunPolicies),
    'keep',
  ),
  steeringMode: define(settingsKeys.chat.steeringMode, z.enum(chatQueueDrainModes), 'one'),
  followUpMode: define(settingsKeys.chat.followUpMode, z.enum(chatQueueDrainModes), 'one'),
  chatCompaction: define(settingsKeys.chat.compaction, compactionConfigCodec, {}),
  draftIds: define(settingsKeys.chat.drafts, z.record(z.string(), z.string()), {}),
  // Ids of workspaces the user pinned; they sort ahead of the rest, in this order
  pinnedWorkspaces: define(settingsKeys.chat.pinnedWorkspaces, z.array(z.string()).max(200), []),
  // Only the tools the user changed, so a tool added later keeps its own default
  toolToggles: define(settingsKeys.tools.toggles, toolModesCodec, {}),
  toolLimitsEnabled: define(settingsKeys.tools.limitsEnabled, z.boolean(), true),
  // A run that reaches either limit pauses and asks instead of stopping on its own
  toolMaxRounds: define(
    settingsKeys.tools.maxRounds,
    countCodec('maxRounds'),
    toolLimitDefaults.maxRounds,
  ),
  toolMaxCalls: define(
    settingsKeys.tools.maxCalls,
    countCodec('maxCalls'),
    toolLimitDefaults.maxCalls,
  ),
  // 0 means the run stops at the limit without asking, which is what a hard cap is for
  toolMaxExtensions: define(
    settingsKeys.tools.maxExtensions,
    countCodec('maxExtensions'),
    toolLimitDefaults.maxExtensions,
  ),
  toolMaxConcurrency: define(
    settingsKeys.tools.maxConcurrency,
    z.codec(
      z.number(),
      z.number().int().min(toolConcurrencyBounds.min).max(toolConcurrencyBounds.max),
      { decode: clampToolConcurrency, encode: clampToolConcurrency },
    ),
    toolConcurrencyDefault,
  ),
  toolApprovalMode: define(
    settingsKeys.tools.approvalMode,
    z.enum(approvalModes),
    defaultApprovalMode,
  ),
  toolApprovals: define(settingsKeys.tools.approvals, approvalRulesCodec, []),
  // Chips under a finished reply; each reply costs one short extra request when on
  toolsFollowUpSuggestions: define(settingsKeys.tools.followUpSuggestions, z.boolean(), false),
  // The model that writes reply suggestions; empty follows the conversation's own model
  toolsSuggestionModel: define(settingsKeys.tools.suggestionModel, z.string().max(200), ''),
  // The first message gets a model-written title; a title the user renamed is kept
  toolsAutoTitles: define(settingsKeys.tools.autoTitles, z.boolean(), true),
  // The model that writes titles; empty follows the conversation's own model
  toolsTitleModel: define(settingsKeys.tools.titleModel, z.string().max(200), ''),
  // The model the advisor consults; empty falls back to the chat's own model
  toolsAdvisorModel: define(settingsKeys.tools.advisorModel, z.string().max(200), ''),
  toolsAdvisorEffort: define(settingsKeys.tools.advisorEffort, sideEffortCodec, ''),
  // The model generate_image draws with; empty leaves the tool reporting that no model is set
  toolsImageModel: define(settingsKeys.tools.imageModel, z.string().max(200), ''),
  // The model of the decision tool; empty falls back to the first decision model on offer
  toolsDecisionModel: define(settingsKeys.tools.decisionModel, z.string().max(200), ''),
  // Which service web_search queries; Exa works without a key
  webSearchProvider: define(
    settingsKeys.tools.webSearchProvider,
    webSearchProviderCodec,
    defaultWebSearchProvider,
  ),
  webFetchProvider: define(
    settingsKeys.tools.webFetchProvider,
    webFetchProviderCodec,
    defaultWebFetchProvider,
  ),
  // The user's own block of the system prompt: behavior and tone for every conversation, on top of
  // the built-in prompt rather than instead of it
  customPrompt: define(settingsKeys.prompt.custom, z.string().max(20_000), ''),
  // Files the user added to the prompt; a workspace root's own AGENTS.md is found, not listed
  instructionFiles: define(settingsKeys.instructions.files, pathSourceCodec, []),
  skillSources: define(settingsKeys.skills.files, pathSourceCodec, []),
  commandSources: define(settingsKeys.commands.files, pathSourceCodec, []),
  // Only the built-in commands the user switched off, so one added later stays available
  commandToggles: define(settingsKeys.commands.toggles, z.record(z.string(), z.boolean()), {}),
  // Only the built-in agents the user switched off, so one added later stays available
  agentToggles: define(settingsKeys.agents.toggles, z.record(z.string(), z.boolean()), {}),
  // Model and effort chosen in the editor for built-in agents, which have no writable file
  agentOverrides: define(settingsKeys.agents.overrides, agentOverridesCodec, {}),
  // Only the built-in squads the user switched off, so one added later stays available
  squadToggles: define(settingsKeys.squads.toggles, z.record(z.string(), z.boolean()), {}),
  // Model and effort chosen in the editor for built-in squads, which have no writable file
  squadOverrides: define(settingsKeys.squads.overrides, squadOverridesCodec, {}),
  // Only the actions the user switched off, so one added later stays available
  actionToggles: define(settingsKeys.actions.toggles, z.record(z.string(), z.boolean()), {}),
  // Off until the user opts in; configured hooks stay in place either way
  hooksEnabled: define(settingsKeys.hooks.enabled, z.boolean(), false),
  hooksTrustedWorkspaces: define(
    settingsKeys.hooks.trustedWorkspaces,
    z.array(z.object({ connectionId: z.string().min(1), path: z.string().min(1) })),
    [],
  ),
  // "provider/model" for prompt and agent hooks; empty follows the chat model
  hooksBackgroundModel: define(settingsKeys.hooks.backgroundModel, z.string().max(200), ''),
  // Empty means every URL is allowed; a non-empty list is the only allowlist for HTTP hooks
  hooksAllowedHttpHookUrls: define(settingsKeys.hooks.allowedHttpHookUrls, z.array(z.string()), []),
  hooksHttpHookAllowedEnvVars: define(
    settingsKeys.hooks.httpHookAllowedEnvVars,
    z.array(z.string()),
    [],
  ),
}

export type SettingName = keyof typeof settings
export type SettingValue<K extends SettingName> = z.output<(typeof settings)[K]['codec']>
export type SettingsValues = { [K in SettingName]: SettingValue<K> }

export const defaultSettings = (): SettingsValues =>
  Object.fromEntries(
    (Object.keys(settings) as SettingName[]).map((name) => [name, settings[name].fallback]),
  ) as SettingsValues

const decodeSetting = <K extends SettingName>(name: K, raw: Settings): SettingValue<K> => {
  const definition = settings[name] as SettingDefinition<SettingValue<K>>
  const stored = raw[definition.key]

  if (isNil(stored)) {
    return definition.fallback
  }

  const decoded = definition.codec.safeDecode(stored)

  return decoded.success ? decoded.data : definition.fallback
}

export const decodeSettings = (raw: Settings): SettingsValues =>
  Object.fromEntries(
    (Object.keys(settings) as SettingName[]).map((name) => [name, decodeSetting(name, raw)]),
  ) as SettingsValues

export const encodeSetting = <K extends SettingName>(
  name: K,
  value: SettingValue<K>,
): SettingsPatch => {
  const definition = settings[name] as SettingDefinition<SettingValue<K>>
  const encoded = definition.codec.safeEncode(value)

  if (!encoded.success) {
    throw new Error(`settings.${name} does not satisfy its schema`)
  }

  return { [definition.key]: encoded.data }
}

// A setting may hold an object, so equality is by serialized value rather than by reference
export const sameSettings = (left: SettingsValues, right: SettingsValues): boolean =>
  (Object.keys(settings) as SettingName[]).every(
    (name) => JSON.stringify(left[name]) === JSON.stringify(right[name]),
  )
