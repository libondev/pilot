import { createI18n } from 'vue-i18n'
import en from '../locales/en.json'
import { DEFAULT_LOCALE, type AppLocale } from './locales.js'

const numberFormats = {
  tokens: { notation: 'compact', maximumFractionDigits: 1 },
  cost: {
    style: 'currency',
    currency: 'USD',
    currencyDisplay: 'narrowSymbol',
    minimumFractionDigits: 2,
    maximumFractionDigits: 6,
  },
} as const

// legacy: false lets the bundler tree-shake the Options API flavour; globalInjection still exposes
// `$t` in templates. Messages are pre-compiled at build time, so the CSP needs no 'unsafe-eval'.
export const i18n = createI18n({
  legacy: false,
  globalInjection: true,
  locale: DEFAULT_LOCALE,
  fallbackLocale: DEFAULT_LOCALE,
  messages: {
    en,
  },
  numberFormats: {
    en: numberFormats,
    'zh-CN': numberFormats,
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

const loadedLocales = new Set<AppLocale>(['en'])
let localeSeq = 0

const loadLocaleMessages = async (locale: AppLocale) => {
  if (loadedLocales.has(locale)) {
    return
  }

  if (locale === 'zh-CN') {
    const mod = await import('../locales/zh-CN.json')
    i18n.global.setLocaleMessage(locale, mod.default)
  }

  loadedLocales.add(locale)
}

// The active locale and the document language are the same fact, so they change together
export const applyLocale = async (locale: AppLocale) => {
  const seq = ++localeSeq

  await loadLocaleMessages(locale)

  if (seq !== localeSeq) {
    return
  }

  i18n.global.locale.value = locale
  document.documentElement.lang = locale
}
