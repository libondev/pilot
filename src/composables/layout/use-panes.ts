import { useHotkey } from '@tanstack/vue-hotkeys'
import { computed } from 'vue'
import { useRightPanel } from './use-right-panel.js'
import { useStoredPane } from './use-stored-pane.js'

const SIDEBAR_MIN = 180
const RIGHT_MIN = 320
const MIDDLE_MIN = 420

export const usePanes = () => {
  const sidebar = useStoredPane({
    width: 'sidebarWidth',
    foldKey: 'sidebarCollapsed',
    edge: 'leading',
    min: SIDEBAR_MIN,
  })

  // The right column opens on demand, so its fold is not worth keeping across launches: every start
  // begins folded and remembers only the width.
  const right = useStoredPane({
    width: 'rightPanelWidth',
    edge: 'trailing',
    min: RIGHT_MIN,
  })

  // Both panes exist only now. Neither is clamped against the window: a width the reader picked is
  // kept at any window size, and the middle column takes the difference.
  const fitAll = () => {
    sidebar.fit()
    right.fit()
  }

  fitAll()

  const toggleSidebar = () => {
    sidebar.collapsed.value = !sidebar.collapsed.value
    fitAll()
  }

  useHotkey('Mod+B', toggleSidebar)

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
  })

  // Showing the panel always lands on the start page: the tabs are kept, the empty state is the start tab.
  const showRight = () => {
    right.collapsed.value = false
    fitAll()
    panel.openStart()
  }

  const toggleRight = () => {
    if (right.collapsed.value) {
      showRight()
    } else {
      right.collapsed.value = true
      fitAll()
    }
  }

  useHotkey('Mod+Alt+B', toggleRight)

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
