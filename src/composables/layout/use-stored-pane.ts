import { onScopeDispose, ref, watch } from 'vue'
import { settings } from '../../settings/schema.js'
import { appSettings, setSetting } from '../use-app-settings.js'

type PaneWidthKey = 'sidebarWidth' | 'rightPanelWidth'
type PaneCollapsedKey = 'sidebarCollapsed' | 'rightPanelCollapsed'

const SAVE_DELAY = 300

// A pane is a view of two settings rather than a private copy: settings.json is what the CLI writes
// and what the next launch reads, so width and collapsed state belong there too.
export const useStoredPane = (options: {
  width: PaneWidthKey
  collapsed: PaneCollapsedKey
  edge: 'leading' | 'trailing'
  min: number
  // Read lazily: the ceiling depends on the other pane, which does not exist while this one is built
  max: () => number
}) => {
  // The pinned panel of a reversed group is the trailing one, so its pixels live in the second slot
  const index = options.edge === 'leading' ? 0 : 1
  const toSizes = (value: number) => (index === 0 ? [value, 0] : [0, value])
  const fallback = settings[options.width].fallback
  const storedWidth = appSettings.value[options.width]

  // Kept apart from `sizes`: a fold zeroes the group size, and unfolding restores this width
  const width = ref(storedWidth > 0 ? storedWidth : fallback)
  const collapsed = ref(appSettings.value[options.collapsed])
  const sizes = ref(toSizes(width.value))

  const fit = () => {
    const ceiling = Math.max(options.max(), options.min)
    const next = Math.min(Math.max(width.value, options.min), ceiling)

    if (next !== width.value) {
      width.value = next
    }

    if (!collapsed.value && next !== sizes.value[index]) {
      sizes.value = toSizes(next)
    }
  }

  let saveTimer: ReturnType<typeof setTimeout> | undefined

  // Both values are written together after the gesture settles, and only when they differ from what
  // the file already says, so mounting does not rewrite settings.json.
  const persist = () => {
    if (appSettings.value[options.width] !== width.value) {
      void setSetting(options.width, width.value)
    }

    if (appSettings.value[options.collapsed] !== collapsed.value) {
      void setSetting(options.collapsed, collapsed.value)
    }
  }

  watch([sizes, collapsed], () => {
    const size = sizes.value[index]

    if (size > 0) {
      width.value = Math.round(size)
    }

    clearTimeout(saveTimer)
    saveTimer = setTimeout(persist, SAVE_DELAY)
  })

  // The file is shared with the CLI, so a change made outside the window lands here too
  watch(
    () => [appSettings.value[options.width], appSettings.value[options.collapsed]] as const,
    ([stored, storedCollapsed], previous) => {
      const widthChanged = stored > 0 && stored !== previous[0]

      if (widthChanged) {
        width.value = stored
      }

      if (storedCollapsed !== collapsed.value) {
        collapsed.value = storedCollapsed
        sizes.value = toSizes(storedCollapsed ? 0 : width.value)
        return
      }

      if (widthChanged) {
        fit()
      }
    },
  )

  onScopeDispose(() => {
    if (saveTimer !== undefined) {
      clearTimeout(saveTimer)
      persist()
    }
  })

  return { sizes, collapsed, width, defaultSizes: toSizes(fallback), fit }
}
