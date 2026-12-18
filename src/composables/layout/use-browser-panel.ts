import type { BrowserPanelState } from '../../../shared/ipc/ipc-api.js'
import { onBeforeUnmount, onMounted, shallowRef } from 'vue'
import { electronApi } from '../../ipc/electron-api.js'

const emptyState = (): BrowserPanelState => ({ active: null, tabs: [], canShare: false })

export const useBrowserPanel = () => {
  const api = electronApi?.browser
  const state = shallowRef<BrowserPanelState>(emptyState())

  const apply = (next: BrowserPanelState | undefined) => {
    if (next) {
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

  onMounted(async () => {
    stopState = api?.onState(apply)
    apply(await api?.current().catch(() => undefined))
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
