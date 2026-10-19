import { useHotkey } from '@tanstack/vue-hotkeys'
import { cachedOn, cachedOff } from 'pxd/utils/event'
import { computed, onScopeDispose, ref, watch } from 'vue'

const STORAGE_KEY = 'fe.layout.sidebar-width'

const MIN_SIZE = [200, 400]
const DEFAULT_WIDTH = 256
const SAVE_DELAY = 200

const clampWidth = (width: number, max: number) =>
  Math.min(Math.max(width, MIN_SIZE[0]), Math.max(max, MIN_SIZE[0]))

const readWidth = (max: number) => {
  try {
    const stored = localStorage.getItem(STORAGE_KEY)

    if (stored === null || stored.trim() === '') {
      return DEFAULT_WIDTH
    }

    const width = Number(stored)

    return Number.isFinite(width) ? clampWidth(width, max) : DEFAULT_WIDTH
  } catch {
    return DEFAULT_WIDTH
  }
}

const writeWidth = (width: number) => {
  try {
    localStorage.setItem(STORAGE_KEY, String(width))
  } catch {
    // Unavailable storage must not break resizing; the width just is not remembered.
  }
}

export const useSidebar = () => {
  const viewport = ref(window.innerWidth)
  const maxWidth = computed(() => Math.max(viewport.value - MIN_SIZE[1], MIN_SIZE[0]))

  const width = ref(readWidth(maxWidth.value))
  const collapsed = ref(false)

  const syncViewport = () => {
    viewport.value = window.innerWidth
  }

  cachedOn(window, 'resize', syncViewport)

  const isSidebarCollapsed = computed(() => collapsed.value)
  const minSize = computed(() => (collapsed.value ? [0, 0] : MIN_SIZE))

  const sizes = computed<number[]>({
    get: () => (collapsed.value ? [0, 0] : [clampWidth(width.value, maxWidth.value), 0]),
    set: (value) => {
      const [leading] = value

      if (!leading) {
        collapsed.value = true
        return
      }

      collapsed.value = false
      width.value = leading
    },
  })

  const toggleSidebar = () => {
    collapsed.value = !collapsed.value
  }

  let saveTimer: ReturnType<typeof setTimeout> | undefined

  // Dragging updates the width on every frame; only the settled value is worth a write.
  watch(width, (value) => {
    clearTimeout(saveTimer)
    saveTimer = setTimeout(() => writeWidth(value), SAVE_DELAY)
  })

  onScopeDispose(() => {
    cachedOff(window, 'resize', syncViewport)

    if (saveTimer !== undefined) {
      clearTimeout(saveTimer)
      writeWidth(width.value)
    }
  })

  useHotkey('Mod+B', toggleSidebar)

  return { sizes, minSize, isSidebarCollapsed, toggleSidebar }
}
