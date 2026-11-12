import { useHotkey } from '@tanstack/vue-hotkeys'
import { cachedOff, cachedOn } from 'pxd/utils/event'
import { computed, onScopeDispose } from 'vue'
import { useRightPanel } from './use-right-panel.js'
import { useStoredPane } from './use-stored-pane.js'

const SIDEBAR_MIN = 180
const RIGHT_MIN = 280
const MIDDLE_MIN = 420

export const usePanes = () => {
  // One budget for three columns: either ceiling is the other pane's width, so neither fits alone
  const budget = () => window.innerWidth - MIDDLE_MIN

  const sidebar = useStoredPane({
    width: 'sidebarWidth',
    collapsed: 'sidebarCollapsed',
    edge: 'leading',
    min: SIDEBAR_MIN,
    max: () => budget() - (right.collapsed.value ? 0 : right.width.value),
  })

  const right = useStoredPane({
    width: 'rightPanelWidth',
    collapsed: 'rightPanelCollapsed',
    edge: 'trailing',
    min: RIGHT_MIN,
    max: () => budget() - (sidebar.collapsed.value ? 0 : sidebar.width.value),
  })

  // Both panes exist only now, and the first fit reads one from the other
  const fitAll = () => {
    sidebar.fit()
    right.fit()
  }

  fitAll()
  cachedOn(window, 'resize', fitAll)
  onScopeDispose(() => cachedOff(window, 'resize', fitAll))

  const toggleSidebar = () => {
    sidebar.collapsed.value = !sidebar.collapsed.value
    fitAll()
  }

  const toggleRight = () => {
    right.collapsed.value = !right.collapsed.value
    fitAll()
  }

  useHotkey('Mod+B', toggleSidebar)
  useHotkey('Mod+Alt+B', toggleRight)

  // A folded third column keeps no floor, or a narrow window squeezes the sidebar for nothing
  const sidebarMinSize = computed(() => [
    SIDEBAR_MIN,
    MIDDLE_MIN + (right.collapsed.value ? 0 : RIGHT_MIN),
  ])

  const panel = useRightPanel({
    reveal: () => {
      right.collapsed.value = false
      fitAll()
    },
    conceal: () => {
      right.collapsed.value = true
      fitAll()
    },
    ensureWidth: (min) => {
      if (right.width.value < min) {
        right.width.value = min
      }
    },
  })

  return {
    sidebar,
    right,
    panel,
    sidebarMinSize,
    rightMinSize: [MIDDLE_MIN, RIGHT_MIN],
    toggleSidebar,
    toggleRight,
  }
}
