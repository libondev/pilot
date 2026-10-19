// The locales the app ships messages for. Adding a language means adding a file in src/locales,
// listing its code here, and mapping it to the component library's locale in App.vue.
export const SUPPORTED_LOCALES = ['en', 'zh-CN'] as const

export type AppLocale = (typeof SUPPORTED_LOCALES)[number]

/** 'system' follows the OS language instead of pinning one. */
export type LocalePreference = 'system' | AppLocale

// English is the source language every catalog is translated from, so it also backs 'system' when
// nothing matches.
export const DEFAULT_LOCALE: AppLocale = 'en'

// Language names stay in their own language: someone who cannot read the current locale still has to
// recognize their own in the list.
export const LOCALE_LABELS: Record<AppLocale, string> = {
  en: 'English',
  'zh-CN': '简体中文',
}

export const isAppLocale = (value: unknown): value is AppLocale =>
  typeof value === 'string' && (SUPPORTED_LOCALES as readonly string[]).includes(value)

export const isLocalePreference = (value: unknown): value is LocalePreference =>
  value === 'system' || isAppLocale(value)

// A stored preference always wins. Otherwise the system tag is matched exactly first, then by base
// language, so 'zh-Hans-CN' and 'zh-TW' both land on the shipped Chinese messages; anything
// unrecognized falls back to English rather than showing untranslated keys.
export const resolveLocale = (preference: LocalePreference, systemLocale: string): AppLocale => {
  if (preference !== 'system') {
    return preference
  }

  const tag = systemLocale.toLowerCase()
  const exact = SUPPORTED_LOCALES.find((locale) => locale.toLowerCase() === tag)

  if (exact) {
    return exact
  }

  const language = tag.split('-')[0]

  return SUPPORTED_LOCALES.find((locale) => locale.split('-')[0] === language) ?? DEFAULT_LOCALE
}
