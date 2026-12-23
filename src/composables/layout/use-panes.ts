import { useHotkey } from '@tanstack/vue-hotkeys'
import { useBrowserPanel } from './use-browser-panel.js'
import { useRightPanel } from './use-right-panel.js'
import { useStoredPane } from './use-stored-pane.js'

const SIDEBAR_MIN = 180
const RIGHT_MIN = 320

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

  const sidebarMinSize = [SIDEBAR_MIN, 0]
  const rightMinSize = [0, RIGHT_MIN]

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

  const browser = useBrowserPanel()

  // The start page is the empty state, so it is only created when the panel has no tabs to show.
  const showRight = () => {
    right.collapsed.value = false
    fitAll()

    if (!panel.tabs.value.length) {
      panel.openStart()
    }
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
    browser,
    sidebarMinSize,
    rightMinSize,
    toggleSidebar,
    toggleRight,
  }
}
