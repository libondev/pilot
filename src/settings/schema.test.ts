import { describe, expect, it } from 'vite-plus/test'
import { settingsKeys } from '../../shared/settings-keys.js'
import {
  decodeSettings,
  defaultSettings,
  encodeSetting,
  sameSettings,
  settings,
  type SettingDefinition,
} from './schema.js'

describe('settings schema', () => {
  it('falls back for absent keys', () => {
    expect(decodeSettings({})).toEqual(defaultSettings())
  })

  it('decodes stored strings into typed values', () => {
    expect(
      decodeSettings({
        [settingsKeys.appearance.reduceMotion]: 'true',
        [settingsKeys.language.locale]: 'zh-CN',
        [settingsKeys.startup.restoreRoute]: 'last',
      }),
    ).toEqual({ locale: 'zh-CN', reduceMotion: true, restoreRoute: 'last' })
  })

  it('falls back when a stored value is not valid', () => {
    expect(
      decodeSettings({
        [settingsKeys.appearance.reduceMotion]: 'yes',
        [settingsKeys.language.locale]: 'fr',
        [settingsKeys.startup.restoreRoute]: 'somewhere',
      }),
    ).toEqual(defaultSettings())
  })

  it('encodes each value under its storage key', () => {
    expect(encodeSetting('reduceMotion', true)).toEqual({
      [settingsKeys.appearance.reduceMotion]: 'true',
    })
    expect(encodeSetting('locale', 'zh-CN')).toEqual({
      [settingsKeys.language.locale]: 'zh-CN',
    })
    expect(encodeSetting('restoreRoute', 'last')).toEqual({
      [settingsKeys.startup.restoreRoute]: 'last',
    })
  })

  it('ignores keys the schema does not own when comparing', () => {
    const next = decodeSettings({ [settingsKeys.startup.lastRoute]: '/sessions/1' })

    expect(sameSettings(next, defaultSettings())).toBe(true)
  })

  it('reports a changed setting as different', () => {
    expect(sameSettings({ ...defaultSettings(), reduceMotion: true }, defaultSettings())).toBe(
      false,
    )
  })

  it('round-trips every default through its codec', () => {
    for (const definition of Object.values(settings) as SettingDefinition<unknown>[]) {
      const encoded = definition.codec.safeEncode(definition.fallback)

      expect(encoded.success).toBe(true)

      if (encoded.success) {
        expect(definition.codec.safeDecode(encoded.data).success).toBe(true)
      }
    }
  })

  it('uses a unique storage key for each setting', () => {
    const keys = Object.values(settings).map((definition) => definition.key)

    expect(new Set(keys).size).toBe(keys.length)
  })
})
