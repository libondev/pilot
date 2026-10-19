import type { AppLocale, LocalePreference } from '../i18n/locales.js'
import type { Router } from 'vue-router'
import { computed, readonly, ref } from 'vue'
import { settingsKeys } from '../../shared/settings-keys.js'
import { applyLocale } from '../i18n/index.js'
import { isLocalePreference, resolveLocale } from '../i18n/locales.js'

// The renderer owns the values; the main process only reads startup.restoreRoute and startup.lastRoute
// at launch. Keys are flat "module.name" strings, so the CLI can set them too.
const ROUTE_SAVE_DELAY = 300

export type RestoreRoute = 'last' | 'home'

type AppSettings = { locale: LocalePreference; reduceMotion: boolean; restoreRoute: RestoreRoute }

// Absent keys fall back to these; the main process treats a missing restoreRoute as 'home' as well
const DEFAULTS: AppSettings = { locale: 'system', reduceMotion: false, restoreRoute: 'home' }

// Absent when the page is opened outside Electron, for example in a plain browser against the dev
// server, where there is no preload to expose it
const api = window.electronAPI as Window['electronAPI'] | undefined

const state = ref<AppSettings>({ ...DEFAULTS })
const error = ref('')

// The OS preference is an accessibility floor rather than a default: when it is on, the app must not
// animate even if the stored setting says otherwise, so the settings switch shows it as on and locked.
const motionPreference = window.matchMedia('(prefers-reduced-motion: reduce)')
const systemReduced = ref(motionPreference.matches)

export const systemReduceMotion = readonly(systemReduced)
export const effectiveReduceMotion = computed(() => systemReduced.value || state.value.reduceMotion)

const describe = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause))

const parseBoolean = (raw: string | undefined, fallback: boolean) => {
  if (raw === 'true') {
    return true
  }

  if (raw === 'false') {
    return false
  }

  return fallback
}

// Only "last" opts in; anything else, including a missing key, opens the home page
const parseRestoreRoute = (raw: string | undefined): RestoreRoute =>
  raw === 'last' ? 'last' : 'home'

// An unrecognized or missing locale means "follow the system" rather than a blind fallback
const parseLocale = (raw: string | undefined): LocalePreference =>
  isLocalePreference(raw) ? raw : DEFAULTS.locale

const parse = (raw: Record<string, string>): AppSettings => ({
  locale: parseLocale(raw[settingsKeys.system.locale]),
  reduceMotion: parseBoolean(raw[settingsKeys.appearance.reduceMotion], DEFAULTS.reduceMotion),
  restoreRoute: parseRestoreRoute(raw[settingsKeys.startup.restoreRoute]),
})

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
}

applyEffectiveLocale()

const apply = (next: { value: Record<string, string>; error: string | null }) => {
  const parsed = parse(next.value)
  error.value = next.error ?? ''

  // lastRoute changes arrive here on every navigation, and they must not re-render the settings page
  if (
    parsed.locale === state.value.locale &&
    parsed.reduceMotion === state.value.reduceMotion &&
    parsed.restoreRoute === state.value.restoreRoute
  ) {
    return
  }

  state.value = parsed
  applyReduceMotion()
  applyEffectiveLocale()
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
    error.value = describe(cause)
  }
}

const update = async (patch: Partial<AppSettings>) => {
  if (!api) {
    return
  }

  const previous = state.value
  state.value = { ...state.value, ...patch }
  applyReduceMotion()
  applyEffectiveLocale()

  try {
    const serialized: Record<string, string> = {}

    if (patch.locale !== undefined) {
      serialized[settingsKeys.system.locale] = patch.locale
    }

    if (patch.reduceMotion !== undefined) {
      serialized[settingsKeys.appearance.reduceMotion] = String(patch.reduceMotion)
    }

    if (patch.restoreRoute !== undefined) {
      serialized[settingsKeys.startup.restoreRoute] = patch.restoreRoute
    }

    await api.settings.update(serialized)
  } catch (cause) {
    // Nothing reached the file, so put the switch back rather than showing an unsaved state
    state.value = previous
    applyReduceMotion()
    applyEffectiveLocale()
    error.value = describe(cause)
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
      error.value = describe(cause)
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

export const setLocale = (value: LocalePreference) => update({ locale: value })
export const setReduceMotion = (value: boolean) => update({ reduceMotion: value })
export const setRestoreRoute = (value: RestoreRoute) => update({ restoreRoute: value })
