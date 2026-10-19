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
export const i18n = createI18n({
  legacy: false,
  globalInjection: true,
  locale: DEFAULT_LOCALE,
  fallbackLocale: DEFAULT_LOCALE,
  messages: {
    en,
    'zh-CN': zhCN,
  },
})

// The active locale and the document language are the same fact, so they change together
export const applyLocale = (locale: AppLocale) => {
  i18n.global.locale.value = locale
  document.documentElement.lang = locale
}

export type { AppLocale, LocalePreference } from './locales.js'
export { DEFAULT_LOCALE, LOCALE_LABELS, SUPPORTED_LOCALES } from './locales.js'
