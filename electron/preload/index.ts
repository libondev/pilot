import type {
  ChatEvent,
  ChatModelRef,
  ChatSessionState,
  ChatSessionSummary,
  ModelCatalog,
} from '../../shared/chat.js'
import type { CredentialInfo, ProtectorAvailability } from '../../shared/credential-store.js'
import type { ModelProvidersState, ProviderDraft } from '../../shared/model-provider-schema.js'
import type { FileState } from '../../shared/settings-file.js'
import type { Settings, SettingsPatch } from '../../shared/settings.js'
import type { ChromeColors } from '../electron-env'
import { ipcRenderer, contextBridge, type IpcRendererEvent } from 'electron'

type CredentialStatus = {
  availability: ProtectorAvailability
  entries: CredentialInfo[]
}

// Allowlist for the renderer: exposing `ipcRenderer` itself would hand it every ipcMain channel
const subscribe = <T>(channel: string, callback: (payload: T) => void) => {
  const listener = (_event: IpcRendererEvent, payload: T) => callback(payload)
  ipcRenderer.on(channel, listener)
  return () => ipcRenderer.off(channel, listener)
}

contextBridge.exposeInMainWorld('electronAPI', {
  setChromeColors: (colors: ChromeColors) => ipcRenderer.send('window:set-chrome-colors', colors),
  cli: {
    status: () => ipcRenderer.invoke('cli:status') as Promise<boolean>,
    install: () => ipcRenderer.invoke('cli:install') as Promise<void>,
    uninstall: () => ipcRenderer.invoke('cli:uninstall') as Promise<void>,
  },
  settings: {
    get: () => ipcRenderer.invoke('settings:get') as Promise<FileState<Settings>>,
    // Only ever a patch; sending the whole document would overwrite the CLI's concurrent change
    update: (patch: SettingsPatch) => ipcRenderer.invoke('settings:update', patch) as Promise<void>,
    onChange: (callback: (state: FileState<Settings>) => void) =>
      subscribe('settings:changed', callback),
  },
  credentials: {
    status: () => ipcRenderer.invoke('credentials:status') as Promise<CredentialStatus>,
    set: (credentialId: string, apiKey: string) =>
      ipcRenderer.invoke('credentials:set', credentialId, apiKey) as Promise<CredentialInfo>,
    delete: (credentialId: string) =>
      ipcRenderer.invoke('credentials:delete', credentialId) as Promise<boolean>,
    verify: (credentialId: string) =>
      ipcRenderer.invoke('credentials:verify', credentialId) as Promise<boolean>,
  },
  models: {
    get: () => ipcRenderer.invoke('models:get') as Promise<ModelProvidersState>,
    save: (draft: ProviderDraft) =>
      ipcRenderer.invoke('models:save', draft) as Promise<ModelProvidersState>,
    delete: (id: string) => ipcRenderer.invoke('models:delete', id) as Promise<ModelProvidersState>,
    onChange: (callback: (state: ModelProvidersState) => void) =>
      subscribe('models:changed', callback),
  },
  chat: {
    list: () => ipcRenderer.invoke('chat:list') as Promise<ChatSessionSummary[]>,
    catalog: () => ipcRenderer.invoke('chat:catalog') as Promise<ModelCatalog>,
    create: (model: ChatModelRef) =>
      ipcRenderer.invoke('chat:create', model) as Promise<ChatSessionState>,
    get: (id: string) => ipcRenderer.invoke('chat:get', id) as Promise<ChatSessionState | null>,
    send: (id: string, text: string) =>
      ipcRenderer.invoke('chat:send', id, text) as Promise<ChatSessionState>,
    abort: (id: string) => ipcRenderer.invoke('chat:abort', id) as Promise<boolean>,
    setModel: (id: string, model: ChatModelRef) =>
      ipcRenderer.invoke('chat:setModel', id, model) as Promise<ChatSessionState>,
    delete: (id: string) => ipcRenderer.invoke('chat:delete', id) as Promise<void>,
    onEvent: (callback: (event: ChatEvent) => void) => subscribe('chat:event', callback),
  },
})

function domReady(condition: DocumentReadyState[] = ['complete', 'interactive']) {
  if (condition.includes(document.readyState)) {
    return Promise.resolve()
  }
  return new Promise<void>((resolve) => {
    const onReadyStateChange = () => {
      if (condition.includes(document.readyState)) {
        document.removeEventListener('readystatechange', onReadyStateChange)
        resolve()
      }
    }
    document.addEventListener('readystatechange', onReadyStateChange)
  })
}

const safeDOM = {
  append(parent: HTMLElement, child: HTMLElement) {
    if (!parent.contains(child)) {
      return parent.appendChild(child)
    }
  },
  remove(parent: HTMLElement, child: HTMLElement) {
    if (parent.contains(child)) {
      return parent.removeChild(child)
    }
  },
}

function installLoadingOverlay() {
  const duration = 200
  const className = `__app-loading__dots2`
  const styleContent = `
@keyframes dots2 {
  0% { content: '⣾'; }
  12.5% { content: '⣽'; }
  25% { content: '⣻'; }
  37.5% { content: '⢿'; }
  50% { content: '⡿'; }
  62.5% { content: '⣟'; }
  75% { content: '⣯'; }
  87.5% { content: '⣷'; }
  100% { content: '⣾'; }
}
.${className}::before {
  content: '⣾';
  animation: dots2 640ms step-end infinite;
}
.__loading-dots {
  position: fixed;
  top: 0;
  left: 0;
  width: 100dvw;
  height: 100dvh;
  display: flex;
  align-items: center;
  justify-content: center;
  backdrop-filter: blur(4px);
  transition: opacity ${duration}ms ease;
}
    `
  const styles = document.createElement('style')
  const overlay = document.createElement('div')

  styles.id = 'loading_dots'
  styles.innerHTML = styleContent
  overlay.className = '__loading-dots'
  overlay.innerHTML = `<div aria-hidden="true" class="${className}"></div>`

  let removing = false
  let detachTimer: ReturnType<typeof setTimeout> | undefined
  let fallbackTimer: ReturnType<typeof setTimeout> | undefined

  const detach = () => {
    clearTimeout(detachTimer)
    safeDOM.remove(document.head, styles)
    safeDOM.remove(document.body, overlay)
  }

  const removeLoading = () => {
    if (removing) {
      return
    }

    removing = true
    clearTimeout(fallbackTimer)
    window.removeEventListener('message', onLoadingMessage)
    overlay.style.opacity = '0'
    overlay.addEventListener('transitionend', detach, { once: true })
    detachTimer = setTimeout(detach, duration + 50)
  }

  const onLoadingMessage = (event: MessageEvent<{ payload?: string } | null>) => {
    if (event.data?.payload === 'removeLoading') {
      removeLoading()
    }
  }

  void domReady().then(() => {
    if (!removing) {
      safeDOM.append(document.head, styles)
      safeDOM.append(document.body, overlay)
    }
  })

  window.addEventListener('message', onLoadingMessage)
  fallbackTimer = setTimeout(removeLoading, 4999)
}

installLoadingOverlay()
