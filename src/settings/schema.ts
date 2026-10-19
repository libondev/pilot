import type { SettingsPatch } from '../../shared/settings-schema.js'
import { z } from 'zod'
import { settingsKeys } from '../../shared/settings-keys.js'
import { SUPPORTED_LOCALES } from '../i18n/locales.js'

/**
 * A setting is a string in settings.json and a typed value in the app. One codec owns both
 * directions, so adding a setting is one declaration instead of a parse branch and a write branch.
 */
export type SettingDefinition<T> = {
  key: string
  fallback: T
  codec: z.ZodType<T, string>
  /** Only needed for values Object.is cannot compare, such as arrays. */
  equals?: (a: T, b: T) => boolean
}

const define = <T>(
  key: string,
  codec: z.ZodType<T, string>,
  fallback: T,
  equals?: (a: T, b: T) => boolean,
): SettingDefinition<T> => ({ key, codec, fallback, equals })

const localeValues = ['system', ...SUPPORTED_LOCALES] as const
const restoreRouteValues = ['home', 'last'] as const

export type RestoreRoute = (typeof restoreRouteValues)[number]

// The file stores "true"/"false"; any other string is rejected and falls back at decode time.
const booleanCodec = z.codec(z.enum(['true', 'false']), z.boolean(), {
  decode: (raw) => raw === 'true',
  encode: (value) => (value ? 'true' : 'false'),
})

export const settings = {
  locale: define(settingsKeys.language.locale, z.enum(localeValues), 'system'),
  reduceMotion: define(settingsKeys.appearance.reduceMotion, booleanCodec, false),
  restoreRoute: define(settingsKeys.startup.restoreRoute, z.enum(restoreRouteValues), 'home'),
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

const sameSetting = <K extends SettingName>(
  name: K,
  left: SettingsValues,
  right: SettingsValues,
): boolean => {
  const definition = settings[name] as SettingDefinition<SettingValue<K>>
  return (definition.equals ?? Object.is)(left[name], right[name])
}

export const sameSettings = (left: SettingsValues, right: SettingsValues): boolean =>
  (Object.keys(settings) as SettingName[]).every((name) => sameSetting(name, left, right))
