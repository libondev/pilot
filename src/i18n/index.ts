import { createI18n } from 'vue-i18n'
import en from '../locales/en.json'
import zhCN from '../locales/zh-CN.json'
import { DEFAULT_LOCALE, type AppLocale } from './locales.js'

// legacy: false lets the bundler tree-shake the Options API flavour; globalInjection still exposes
// `$t` in templates. Messages are pre-compiled at build time, so the CSP needs no 'unsafe-eval'.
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
      cost: {
        style: 'currency',
        currency: 'USD',
        currencyDisplay: 'narrowSymbol',
        minimumFractionDigits: 2,
        maximumFractionDigits: 6,
      },
    },
    'zh-CN': {
      tokens: { notation: 'compact', maximumFractionDigits: 1 },
      cost: {
        style: 'currency',
        currency: 'USD',
        currencyDisplay: 'narrowSymbol',
        minimumFractionDigits: 2,
        maximumFractionDigits: 6,
      },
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
      sourceDate: { year: 'numeric', month: 'short', day: 'numeric' },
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
      sourceDate: { year: 'numeric', month: 'numeric', day: 'numeric' },
    },
  },
})

// The active locale and the document language are the same fact, so they change together
export const applyLocale = (locale: AppLocale) => {
  i18n.global.locale.value = locale
  document.documentElement.lang = locale
}
