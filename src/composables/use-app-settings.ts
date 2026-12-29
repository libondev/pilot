import type { FileState, Settings } from '../../shared/settings/settings-schema.js'
import type { ZoomPercent } from '../../shared/settings/zoom.js'
import type { AppLocale } from '../i18n/locales.js'
import type { Router } from 'vue-router'
import { isNil } from 'pxd/utils/is'
import { computed, shallowReadonly, shallowRef } from 'vue'
import { settingsKeys } from '../../shared/settings/settings-keys.js'
import { errorText } from '../i18n/errors.js'
import { applyLocale, i18n } from '../i18n/index.js'
import { resolveLocale } from '../i18n/locales.js'
import { electronApi as api } from '../ipc/electron-api.js'
import {
  decodeSettings,
  defaultSettings,
  encodeSetting,
  sameSettings,
  type SettingName,
  type SettingValue,
  type SettingsValues,
} from '../settings/schema.js'

// The renderer owns the values; the main process reads startup.* and the instructions/tools keys on
// demand. Keys are flat "module.name" strings, so the CLI can set them too.
const ROUTE_SAVE_DELAY = 300

const state = shallowRef<SettingsValues>(defaultSettings())
const error = shallowRef('')

// The OS preference is an accessibility floor rather than a default: when it is on, the app must not
// animate even if the stored setting says otherwise, so the switch shows it as on and locked.
const motionPreference = window.matchMedia('(prefers-reduced-motion: reduce)')
const systemReduced = shallowRef(motionPreference.matches)

export const systemReduceMotion = readonly(systemReduced)
export const effectiveReduceMotion = computed(() => systemReduced.value || state.value.reduceMotion)

let appliedReduceMotion: boolean | undefined

// pxd derives every animation duration from --duration and useMotionReduced() watches the root
// element, so one inline property reaches the whole library; removing it falls back to the theme and
// to prefers-reduced-motion.
const applyReduceMotion = () => {
  const reduced = effectiveReduceMotion.value

  if (appliedReduceMotion === reduced) {
    return
  }

  appliedReduceMotion = reduced
  const root = document.documentElement

  if (reduced) {
    root.style.setProperty('--duration', '0s')
    return
  }

  root.style.removeProperty('--duration')
}

motionPreference.addEventListener('change', (event) => {
  systemReduced.value = event.matches
  applyReduceMotion()
})

// Also covers a page without electronAPI, and makes the first painted frame match a preference that
// was already on before launch
applyReduceMotion()

const systemLocale = navigator.language

export const effectiveLocale = computed(() => resolveLocale(state.value.locale, systemLocale))

let appliedLocale: AppLocale | undefined

// The active messages and the document's lang attribute are the same fact, so they change together
const applyEffectiveLocale = async () => {
  const locale = effectiveLocale.value

  if (appliedLocale === locale) {
    return
  }

  appliedLocale = locale
  await applyLocale(locale)

  if (appliedLocale !== locale) {
    return
  }

  // The tray and context menus are drawn outside the renderer, so their text needs the same language
  // pushed over
  api?.setTrayText({ show: i18n.global.t('tray.show'), quit: i18n.global.t('tray.quit') })
  api?.setContextMenuText({
    cut: i18n.global.t('contextMenu.cut'),
    copy: i18n.global.t('contextMenu.copy'),
    paste: i18n.global.t('contextMenu.paste'),
  })
  api?.setQuitText({
    title: i18n.global.t('tray.quitPrompt.title'),
    message: i18n.global.t('tray.quitPrompt.message', { names: '{names}' }),
    detail: i18n.global.t('tray.quitPrompt.detail'),
    stop: i18n.global.t('tray.quitPrompt.stop'),
    keep: i18n.global.t('tray.quitPrompt.keep'),
    cancel: i18n.global.t('tray.quitPrompt.cancel'),
  })
}

let initialLocaleReady: Promise<void> = applyEffectiveLocale()

// The content zooms through CSS instead of webContents, so the caption strip above it keeps its
// natural size. App.vue reads the variable.
let appliedZoom: ZoomPercent | undefined

const applyZoom = () => {
  const zoom = state.value.zoom

  if (appliedZoom === zoom) {
    return
  }

  appliedZoom = zoom
  const root = document.documentElement

  if (zoom === 100) {
    root.style.removeProperty('--app-zoom')
    return
  }

  root.style.setProperty('--app-zoom', String(zoom / 100))
}

let appliedFonts: string | undefined

const applyFont = (property: string, family: string) => {
  const { style } = document.documentElement
  const value = family.trim().replace(/,+$/, '')

  if (value) {
    style.setProperty(property, value)
    return
  }

  style.removeProperty(property)
}

const applyFonts = () => {
  const { uiFont, codeFont } = state.value
  const fonts = `${uiFont}\n${codeFont}`

  if (appliedFonts === fonts) {
    return
  }

  appliedFonts = fonts
  applyFont('--font-user-sans', uiFont)
  applyFont('--font-user-mono', codeFont)
}

const applyEffects = async () => {
  applyReduceMotion()
  applyZoom()
  applyFonts()
  await applyEffectiveLocale()
}

const apply = async (next: FileState<Settings>) => {
  const parsed = decodeSettings(next.value)
  error.value = next.error ? errorText(next.error) : ''

  // lastRoute changes arrive here on every navigation; the schema ignores keys it does not own, so
  // the comparison keeps them from re-rendering the page
  if (sameSettings(parsed, state.value)) {
    await initialLocaleReady
    return
  }

  state.value = parsed
  await applyEffects()
}

// Runs before mount, so the first painted frame already has the reduced-motion and locale overrides
export const initAppSettings = async () => {
  if (!api) {
    await initialLocaleReady
    return
  }

  try {
    await apply(await api.settings.get())
    api.settings.onChange((next) => void apply(next))
  } catch (cause) {
    error.value = errorText(cause)
  }
}

export const setSetting = async <K extends SettingName>(name: K, value: SettingValue<K>) => {
  if (!api) {
    return
  }

  const previous = state.value[name]
  state.value = { ...state.value, [name]: value } as SettingsValues
  void applyEffects()

  try {
    await api.settings.update(encodeSetting(name, value))
  } catch (cause) {
    // Only this key failed, so a concurrent update to another setting must survive the rollback
    state.value = { ...state.value, [name]: previous } as SettingsValues
    void applyEffects()
    error.value = errorText(cause)
  }
}

export const trackLastRoute = (router: Router) => {
  if (!api) {
    return
  }

  const client = api
  let pending: string | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let firstNavigation = true

  const write = () => {
    if (isNil(pending)) {
      return
    }

    const route = pending
    pending = undefined
    void client.settings.update({ [settingsKeys.startup.lastRoute]: route }).catch((cause) => {
      error.value = errorText(cause)
    })
  }

  router.afterEach((to) => {
    const initial = firstNavigation
    firstNavigation = false

    // A path that matched nothing would restore into an empty page next launch
    if (to.matched.length === 0) {
      return
    }

    // With restoring off the launch always starts at "/", and recording that would erase the page the
    // user actually left, so only later navigations count
    if (initial && state.value.restoreRoute === 'home') {
      return
    }

    pending = to.fullPath
    clearTimeout(timer)
    timer = setTimeout(write, ROUTE_SAVE_DELAY)
  })

  // Quitting right after a click would otherwise drop the debounced write
  window.addEventListener('pagehide', write)
}

export const appSettings = shallowReadonly(state)
export const appSettingsError = shallowReadonly(error)
