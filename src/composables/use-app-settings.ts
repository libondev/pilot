import type { FileState, Settings } from '../../shared/settings/settings-schema.js'
import type { ZoomPercent } from '../../shared/settings/zoom.js'
import type { AppLocale } from '../i18n/locales.js'
import type { Router } from 'vue-router'
import { computed, readonly, ref } from 'vue'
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
import { preventDefault } from '../utils/events.js'

// The renderer owns the values. The main process reads startup.* at launch and the instructions and
// tools keys when it needs them. Keys are flat "module.name" strings, so the CLI can set them too.
const ROUTE_SAVE_DELAY = 300

const state = ref<SettingsValues>(defaultSettings())
const error = ref('')

// The OS preference is an accessibility floor rather than a default: when it is on, the app must not
// animate even if the stored setting says otherwise, so the settings switch shows it as on and locked.
const motionPreference = window.matchMedia('(prefers-reduced-motion: reduce)')
const systemReduced = ref(motionPreference.matches)

export const systemReduceMotion = readonly(systemReduced)
export const effectiveReduceMotion = computed(() => systemReduced.value || state.value.reduceMotion)

let appliedReduceMotion: boolean | undefined

// pxd derives every animation duration from --duration and useMotionReduced() watches the root
// element, so one inline property reaches the whole component library. Removing it falls back to the
// theme default and to prefers-reduced-motion.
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

// Follow the OS setting while the window stays open, including when it changes mid-session
motionPreference.addEventListener('change', (event) => {
  systemReduced.value = event.matches
  applyReduceMotion()
})

// Also covers a page without electronAPI, and makes the first painted frame match a preference that
// was already on before launch
applyReduceMotion()

// navigator.language cannot change while the document lives, so one read is enough
const systemLocale = navigator.language

export const effectiveLocale = computed(() => resolveLocale(state.value.locale, systemLocale))

let appliedLocale: AppLocale | undefined

// The active messages and the document's lang attribute are the same fact, so they change together
const applyEffectiveLocale = () => {
  const locale = effectiveLocale.value

  if (appliedLocale === locale) {
    return
  }

  appliedLocale = locale
  applyLocale(locale)

  // The tray menu is drawn outside the renderer, so its text needs the same language pushed over
  api?.setTrayText({ show: i18n.global.t('tray.show'), quit: i18n.global.t('tray.quit') })
}

applyEffectiveLocale()

// The content zooms through CSS instead of webContents, so the caption strip above it — the header
// the app paints and the native button bar — keeps its natural size at every level. App.vue reads the
// variable; removing it falls back to the unzoomed layout.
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

document.addEventListener(
  'wheel',
  (event) => {
    if (event.ctrlKey) {
      preventDefault(event)
    }
  },
  { passive: false },
)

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

// One place so a new setting with a side effect does not have to remember every caller
const applyEffects = () => {
  applyReduceMotion()
  applyEffectiveLocale()
  applyZoom()
  applyFonts()
}

const apply = (next: FileState<Settings>) => {
  const parsed = decodeSettings(next.value)
  error.value = next.error ? errorText(next.error) : ''

  // lastRoute changes arrive here on every navigation; the schema ignores keys it does not own, so
  // the comparison keeps them from re-rendering the page
  if (sameSettings(parsed, state.value)) {
    return
  }

  state.value = parsed
  applyEffects()
}

// Runs before mount, so the first painted frame already has the reduced-motion override in place
export const initAppSettings = async () => {
  if (!api) {
    return
  }

  try {
    apply(await api.settings.get())
    api.settings.onChange(apply)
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
  applyEffects()

  try {
    await api.settings.update(encodeSetting(name, value))
  } catch (cause) {
    // Only this key failed, so a concurrent update to another setting must survive the rollback
    state.value = { ...state.value, [name]: previous } as SettingsValues
    applyEffects()
    error.value = errorText(cause)
  }
}

// Records the page after every navigation, so the next launch can reopen it.
export const trackLastRoute = (router: Router) => {
  if (!api) {
    return
  }

  const client = api
  let pending: string | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let firstNavigation = true

  const write = () => {
    if (pending === undefined) {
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

    // With restoring off the launch always starts at "/", and recording that would erase the page
    // the user actually left last time, so only later navigations count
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

export const appSettings = readonly(state)
export const appSettingsError = readonly(error)
