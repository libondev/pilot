import type { ChatEffortLevel } from '../../shared/chat/chat.js'
import type {
  Settings,
  SettingsPatch,
  SettingsValue,
} from '../../shared/settings/settings-schema.js'
import { z } from 'zod'
import { chatEffortLevels, isChatEffortLevel } from '../../shared/chat/chat.js'
import { approvalRulesCodec } from '../../shared/settings/approvals.js'
import { pathSourceCodec } from '../../shared/settings/path-source.js'
import { settingsKeys } from '../../shared/settings/settings-keys.js'
import { zoomPercents } from '../../shared/settings/zoom.js'
import {
  advisorTurnsBounds,
  advisorTurnsDefault,
  clampAdvisorTurns,
} from '../../shared/tools/advisor-context.js'
import { parseToolModes, toolModes } from '../../shared/tools/tool-catalog.js'
import {
  clampToolLimit,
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
 * A setting is a JSON value in settings.json and a typed value in the app. One codec owns both
 * directions, so adding a setting is one declaration instead of a parse branch and a write branch.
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

// Same treatment, and the fallback is the fetcher that needs no service and no key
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

// The advisor reads the newest turns; 0 sends everything, which is also what a hand-edited file
// means when the number makes no sense
const advisorTurnsCodec = z.codec(
  z.number(),
  z.number().int().min(advisorTurnsBounds.min).max(advisorTurnsBounds.max),
  {
    decode: clampAdvisorTurns,
    encode: clampAdvisorTurns,
  },
)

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

// A level belongs to a model, so the file keeps one entry per model and an entry that no longer
// makes sense is dropped instead of invalidating the others.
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
    // Copied, so an object taken from reactive state never reaches the IPC clone
    encode: (value) => ({ ...value }),
  },
)

export const settings = {
  locale: define(settingsKeys.language.locale, z.enum(localeValues), 'system'),
  reduceMotion: define(settingsKeys.appearance.reduceMotion, z.boolean(), false),
  restoreRoute: define(settingsKeys.startup.restoreRoute, z.enum(restoreRouteValues), 'home'),
  keepInTray: define(settingsKeys.window.keepInTray, z.boolean(), true),
  settingsSection: define(settingsKeys.settings.section, z.enum(settingsSections), 'appearance'),
  sidebarWidth: define(settingsKeys.appearance.sidebarWidth, pixelCodec, 256),
  sidebarCollapsed: define(settingsKeys.appearance.sidebarCollapsed, z.boolean(), false),
  rightPanelWidth: define(settingsKeys.appearance.rightPanelWidth, pixelCodec, 580),
  rightPanelCollapsed: define(settingsKeys.appearance.rightPanelCollapsed, z.boolean(), true),
  wrapPreview: define(settingsKeys.appearance.wrapPreview, z.boolean(), true),
  zoom: define(settingsKeys.appearance.zoom, z.literal(zoomPercents), 100),
  // Where a conversation without a folder of its own writes generated files; empty is downloads
  defaultWorkspaceDir: define(settingsKeys.workspace.defaultDir, z.string().max(4096), ''),
  // A CSS font stack typed by the user; empty keeps the stack global.css falls back to
  uiFont: define(settingsKeys.appearance.uiFont, z.string().max(200), ''),
  codeFont: define(settingsKeys.appearance.codeFont, z.string().max(200), ''),
  // `providerId/modelId`, the key a model is remembered under; provider ids never contain a slash
  chatModel: define(settingsKeys.chat.defaultModel, z.string(), ''),
  chatEfforts: define(settingsKeys.chat.efforts, chatEffortsCodec, {}),
  sendMode: define(settingsKeys.chat.sendMode, z.enum(['queue', 'interject']), 'queue'),
  modelSwitchWarning: define(settingsKeys.chat.modelSwitchWarning, z.boolean(), true),
  followUpSuggestions: define(settingsKeys.chat.followUpSuggestions, z.boolean(), false),
  suggestionModel: define(settingsKeys.chat.suggestionModel, z.string().max(200), ''),
  draftIds: define(settingsKeys.chat.drafts, z.record(z.string(), z.string()), {}),
  // Only the tools the user changed, so a tool added later keeps its own default
  toolToggles: define(settingsKeys.tools.toggles, toolModesCodec, {}),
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
  toolApprovalMode: define(
    settingsKeys.tools.approvalMode,
    z.enum(['partial', 'ask', 'allow']),
    'partial',
  ),
  // The "always" answers a run stored; the list is shown and revocable in the tools section
  toolApprovals: define(settingsKeys.tools.approvals, approvalRulesCodec, []),
  // The model the explore sub-agent runs on, spelled "provider/model"; empty is "inherit"
  toolsSubagentModel: define(settingsKeys.tools.subagentModel, z.string().max(200), ''),
  // The model the advisor consults; empty falls back to the chat's own model
  toolsAdvisorModel: define(settingsKeys.tools.advisorModel, z.string().max(200), ''),
  // How many of the newest turns the advisor reads; one turn is one user message with its reply
  toolsAdvisorTurns: define(
    settingsKeys.tools.advisorTurns,
    advisorTurnsCodec,
    advisorTurnsDefault,
  ),
  // Which service web_search queries; Exa works without a key
  webSearchProvider: define(
    settingsKeys.tools.webSearchProvider,
    webSearchProviderCodec,
    defaultWebSearchProvider,
  ),
  // Which service web_fetch reads pages with; the built-in fetcher is the default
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
  // Skill sources the user imported; the default skill directories are found, not listed
  skillSources: define(settingsKeys.skills.files, pathSourceCodec, []),
  // Command sources the user imported; the default prompt directories are found, not listed
  commandSources: define(settingsKeys.commands.files, pathSourceCodec, []),
  // Only the built-in commands the user switched off, so one added later stays available
  commandToggles: define(settingsKeys.commands.toggles, z.record(z.string(), z.boolean()), {}),
  // A temporary master switch; configured hooks stay in place while it is on
  hooksDisableAll: define(settingsKeys.hooks.disableAll, z.boolean(), false),
  // Workspace roots allowed to contribute project and local hook files
  hooksTrustedWorkspaces: define(settingsKeys.hooks.trustedWorkspaces, z.array(z.string()), []),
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

  if (stored === undefined) {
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
