import { createI18n } from 'vue-i18n'
import en from '../locales/en.json'
import zhCN from '../locales/zh-CN.json'
import { DEFAULT_LOCALE, type AppLocale } from './locales.js'

// legacy: false drops the Options API flavour, so the bundler can tree-shake it; globalInjection
// then still exposes `$t` in every template, which is what the pages here use. A component that
// needs `locale`, `d` or `n` calls useI18n() instead.
//
// The messages are pre-compiled at build time by @intlify/unplugin-vue-i18n (see vite.config.ts), so
// nothing compiles messages at runtime and the app needs no 'unsafe-eval' in its CSP.
// Token counts read better compact than as full digits: `n(value, 'tokens')` renders 45231 as
// "45.2K" in English and "4.5万" in Chinese, following each locale's own scaling unit.
export const i18n = createI18n({
  legacy: false,
  globalInjection: true,
  locale: DEFAULT_LOCALE,
  fallbackLocale: DEFAULT_LOCALE,
  messages: {
    en,
    'zh-CN': zhCN,
  },
  numberFormats: {
    en: {
      tokens: { notation: 'compact', maximumFractionDigits: 1 },
    },
    'zh-CN': {
      tokens: { notation: 'compact', maximumFractionDigits: 1 },
    },
  },
  datetimeFormats: {
    en: {
      messageTime: {
        year: 'numeric',
        month: 'short',
        day: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
      },
      messageTimeThisYear: {
        month: 'short',
        day: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
      },
    },
    'zh-CN': {
      messageTime: {
        year: 'numeric',
        month: 'numeric',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      },
      messageTimeThisYear: {
        month: 'numeric',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      },
    },
  },
})

// The active locale and the document language are the same fact, so they change together
export const applyLocale = (locale: AppLocale) => {
  i18n.global.locale.value = locale
  document.documentElement.lang = locale
}

export type { AppLocale, LocalePreference } from './locales.js'
export { DEFAULT_LOCALE, LOCALE_LABELS, SUPPORTED_LOCALES } from './locales.js'
