import { useHotkey } from '@tanstack/vue-hotkeys'
import { cachedOn, cachedOff } from 'pxd/utils/event'
import { onScopeDispose, ref, watch } from 'vue'
import { settings } from '../../settings/schema.js'
import { appSettings, setSetting } from '../use-app-settings.js'

// The sidebar is a view of two settings rather than a private copy: settings.json is what the CLI
// writes and what the next launch reads, so width and collapsed state belong there too.
const MIN_TRAILING = 400
const MIN_WIDTH = 180
const DEFAULT_WIDTH = settings.sidebarWidth.fallback
const SAVE_DELAY = 300

const MIN_SIZE = [MIN_WIDTH, MIN_TRAILING]
const DEFAULT_SIZES = [DEFAULT_WIDTH, 0]

const fitWidth = (width: number) =>
  Math.min(Math.max(width, MIN_WIDTH), Math.max(window.innerWidth - MIN_TRAILING, MIN_WIDTH))

export const useSidebar = () => {
  const storedWidth = appSettings.value.sidebarWidth
  const width = ref(fitWidth(storedWidth > 0 ? storedWidth : DEFAULT_WIDTH))
  const collapsed = ref(appSettings.value.sidebarCollapsed)
  const sizes = ref<number[]>([width.value, 0])

  const syncViewport = () => {
    if (!collapsed.value) {
      sizes.value = [fitWidth(sizes.value[0]), 0]
    }
  }

  cachedOn(window, 'resize', syncViewport)

  const toggleSidebar = () => {
    collapsed.value = !collapsed.value
  }

  // Both values are written together after the gesture settles, and only when they differ from what
  // the file already says, so mounting does not rewrite settings.json.
  const persist = () => {
    if (appSettings.value.sidebarWidth !== width.value) {
      void setSetting('sidebarWidth', width.value)
    }

    if (appSettings.value.sidebarCollapsed !== collapsed.value) {
      void setSetting('sidebarCollapsed', collapsed.value)
    }
  }

  // settings.json is the source of truth, so a change made outside this window — `pilot settings
  // set` on the CLI, a future second window — reaches the sidebar instead of being ignored. The
  // writes back are no-ops while the values agree, which is also what keeps this from looping with
  // the debounced persist below.
  watch(
    () => [appSettings.value.sidebarWidth, appSettings.value.sidebarCollapsed] as const,
    ([storedWidth, storedCollapsed]) => {
      if (storedWidth > 0 && storedWidth !== width.value) {
        width.value = fitWidth(storedWidth)
      }

      if (storedCollapsed !== collapsed.value) {
        collapsed.value = storedCollapsed
        // A fold is a zero leading size; an expand restores the last real width
        sizes.value = [storedCollapsed ? 0 : width.value, 0]
      } else if (!storedCollapsed && width.value !== sizes.value[0]) {
        sizes.value = [width.value, 0]
      }
    },
  )

  let saveTimer: ReturnType<typeof setTimeout> | undefined

  // A fold arrives as a zero leading size, so `width` keeps the last real width for the next expand
  // and for settings.json
  watch([sizes, collapsed], () => {
    if (sizes.value[0] > 0) {
      width.value = sizes.value[0]
    }

    clearTimeout(saveTimer)
    saveTimer = setTimeout(persist, SAVE_DELAY)
  })

  onScopeDispose(() => {
    cachedOff(window, 'resize', syncViewport)

    if (saveTimer !== undefined) {
      clearTimeout(saveTimer)
      persist()
    }
  })

  useHotkey('Mod+B', toggleSidebar)

  return { sizes, collapsed, minSize: MIN_SIZE, defaultSizes: DEFAULT_SIZES, toggleSidebar }
}
