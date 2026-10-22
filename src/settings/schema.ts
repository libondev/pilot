import type { SettingsPatch } from '../../shared/settings/settings-schema.js'
import { z } from 'zod'
import { settingsKeys } from '../../shared/settings/settings-keys.js'
import { SUPPORTED_LOCALES } from '../i18n/locales.js'

/**
 * A setting is a string in settings.json and a typed value in the app. One codec owns both
 * directions, so adding a setting is one declaration instead of a parse branch and a write branch.
 */
export type SettingDefinition<T> = {
  key: string
  fallback: T
  codec: z.ZodType<T, string>
}

const define = <T>(
  key: string,
  codec: z.ZodType<T, string>,
  fallback: T,
): SettingDefinition<T> => ({
  key,
  codec,
  fallback,
})

const localeValues = ['system', ...SUPPORTED_LOCALES] as const
const restoreRouteValues = ['home', 'last'] as const

export type RestoreRoute = (typeof restoreRouteValues)[number]

// The file stores "true"/"false"; any other string is rejected and falls back at decode time.
const booleanCodec = z.codec(z.enum(['true', 'false']), z.boolean(), {
  decode: (raw) => raw === 'true',
  encode: (value) => (value ? 'true' : 'false'),
})

// Widths are stored as whole pixels, like every other setting a person may edit by hand.
const pixelCodec = z.codec(z.string().regex(/^\d{1,5}$/), z.number().int().min(0).max(99_999), {
  decode: (raw) => Number(raw),
  encode: (value) => String(Math.round(value)),
})

export const settings = {
  locale: define(settingsKeys.language.locale, z.enum(localeValues), 'system'),
  reduceMotion: define(settingsKeys.appearance.reduceMotion, booleanCodec, false),
  restoreRoute: define(settingsKeys.startup.restoreRoute, z.enum(restoreRouteValues), 'home'),
  sidebarWidth: define(settingsKeys.appearance.sidebarWidth, pixelCodec, 256),
  sidebarCollapsed: define(settingsKeys.appearance.sidebarCollapsed, booleanCodec, false),
}

export type SettingName = keyof typeof settings
export type SettingValue<K extends SettingName> = z.output<(typeof settings)[K]['codec']>
export type SettingsValues = { [K in SettingName]: SettingValue<K> }

export const defaultSettings = (): SettingsValues =>
  Object.fromEntries(
    (Object.keys(settings) as SettingName[]).map((name) => [name, settings[name].fallback]),
  ) as SettingsValues

const decodeSetting = <K extends SettingName>(
  name: K,
  raw: Record<string, string>,
): SettingValue<K> => {
  const definition = settings[name] as SettingDefinition<SettingValue<K>>
  const stored = raw[definition.key]

  if (stored === undefined) {
    return definition.fallback
  }

  const decoded = definition.codec.safeDecode(stored)

  return decoded.success ? decoded.data : definition.fallback
}

export const decodeSettings = (raw: Record<string, string>): SettingsValues =>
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

// Every setting decodes to a primitive, so a value comparison is enough
export const sameSettings = (left: SettingsValues, right: SettingsValues): boolean =>
  (Object.keys(settings) as SettingName[]).every((name) => Object.is(left[name], right[name]))
