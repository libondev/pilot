import { isNil } from 'pxd/utils/is'
import { onScopeDispose, shallowRef, watch } from 'vue'
import { settings } from '../../settings/schema.js'
import { appSettings, setSetting } from '../use-app-settings.js'

type PaneWidthKey = 'sidebarWidth' | 'rightPanelWidth'

const SAVE_DELAY = 300

/**
 * A pane whose width lives in settings.json. `foldKey` stores the fold too; without it the pane
 * starts folded and its fold lasts this window.
 */
export const useStoredPane = (options: {
  width: PaneWidthKey
  foldKey?: 'sidebarCollapsed'
  edge: 'leading' | 'trailing'
  min: number
}) => {
  // The pinned panel of a reversed group is the trailing one, so its pixels live in the second slot
  const index = options.edge === 'leading' ? 0 : 1
  const toSizes = (value: number) => (index === 0 ? [value, 0] : [0, value])
  const fallback = settings[options.width].fallback
  const storedWidth = appSettings.value[options.width]
  const foldKey = options.foldKey

  // Kept apart from `sizes`: a fold zeroes the group size, and unfolding restores this width
  const width = shallowRef(storedWidth > 0 ? storedWidth : fallback)
  const collapsed = shallowRef(foldKey ? appSettings.value[foldKey] : true)
  const sizes = shallowRef(toSizes(width.value))

  // The width is the reader's: only the pane's own floor is enforced. A narrow window squeezes the
  // middle column instead, because clamping here would undo the width just dragged and saved.
  const fit = () => {
    const next = Math.max(width.value, options.min)

    if (next !== width.value) {
      width.value = next
    }

    if (!collapsed.value && next !== sizes.value[index]) {
      sizes.value = toSizes(next)
    }
  }

  let saveTimer: ReturnType<typeof setTimeout> | undefined

  // Written after the gesture settles, and only when a value differs from what the file already
  // says, so mounting does not rewrite settings.json.
  const persist = () => {
    if (appSettings.value[options.width] !== width.value) {
      void setSetting(options.width, width.value)
    }

    if (foldKey && appSettings.value[foldKey] !== collapsed.value) {
      void setSetting(foldKey, collapsed.value)
    }
  }

  const schedulePersist = () => {
    clearTimeout(saveTimer)
    saveTimer = setTimeout(persist, SAVE_DELAY)
  }

  // The splitter commits only user gestures (drag settle, keyboard step, reset); the collapse prop
  // alone never rewrites the sizes.
  const commitSize = (value?: readonly number[] | null) => {
    if (!value || collapsed.value) {
      return
    }

    const size = value[index]

    if (typeof size !== 'number' || !Number.isFinite(size) || size <= 0) {
      return
    }

    const next = Math.max(Math.round(size), options.min)

    if (next !== size) {
      sizes.value = toSizes(next)
    }

    if (next !== width.value) {
      width.value = next
      schedulePersist()
    }
  }

  watch(collapsed, schedulePersist)

  // The file is shared with the CLI, so a change made outside the window lands here too
  watch(
    () =>
      [appSettings.value[options.width], foldKey ? appSettings.value[foldKey] : undefined] as const,
    ([stored, storedFold], previous) => {
      const widthChanged = stored > 0 && stored !== previous[0]

      if (widthChanged) {
        width.value = stored
      }

      if (!isNil(storedFold) && storedFold !== collapsed.value) {
        collapsed.value = storedFold
        sizes.value = toSizes(storedFold ? 0 : width.value)
        return
      }

      if (widthChanged) {
        fit()
      }
    },
  )

  onScopeDispose(() => {
    if (!isNil(saveTimer)) {
      clearTimeout(saveTimer)
      persist()
    }
  })

  return { sizes, collapsed, width, defaultSizes: toSizes(fallback), fit, commitSize }
}
