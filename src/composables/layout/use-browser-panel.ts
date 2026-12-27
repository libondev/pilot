import type { BrowserPanelState } from '../../../shared/ipc/ipc-api.js'
import { onBeforeUnmount, onMounted, shallowRef } from 'vue'
import { electronApi } from '../../ipc/electron-api.js'
import { whenIdle } from '../when-idle.js'

const emptyState = (): BrowserPanelState => ({ active: null, tabs: [], canShare: false })

export const useBrowserPanel = () => {
  const api = electronApi?.browser
  const state = shallowRef<BrowserPanelState>(emptyState())
  let loaded = false

  const apply = (next: BrowserPanelState | undefined) => {
    if (next) {
      loaded = true
      state.value = next
    }
  }

  const call = async (pending: Promise<BrowserPanelState> | undefined) => {
    if (!pending) {
      return undefined
    }

    try {
      const next = await pending
      apply(next)

      return next
    } catch {
      return undefined
    }
  }

  let stopState: (() => void) | undefined

  onMounted(() => {
    stopState = api?.onState(apply)
    // Main pushes browser state whenever a tab opens; read the initial snapshot once idle.
    whenIdle(() => {
      if (!loaded) {
        void api
          ?.current()
          .then(apply)
          .catch(() => undefined)
      }
    })
  })

  onBeforeUnmount(() => stopState?.())

  return {
    state,
    open: () => call(api?.open()),
    show: () => call(api?.show()),
    go: (url: string, options?: { own?: boolean }) => call(api?.go(url, options)),
    back: () => call(api?.back()),
    forward: () => call(api?.forward()),
    reload: () => call(api?.reload()),
    stop: async () => {
      await api?.stop()
    },
    select: (tab: string) => call(api?.select(tab)),
    close: (tab: string) => call(api?.close(tab)),
    share: (tab: string) => call(api?.share(tab)),
    attach: (tab: string, webContentsId: number) => api?.attach(tab, webContentsId),
    setVisible: (visible: boolean) => api?.setVisible(visible),
    onReveal: (callback: (tab: string) => void) => api?.onReveal(callback) ?? (() => undefined),
  }
}
