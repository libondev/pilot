import type {
  ChatContainer,
  ChatDraft,
  ChatEvent,
  ChatModelRef,
  ChatSessionState,
  ChatSessionSummary,
  ChatThinkingLevel,
  ModelCatalog,
} from '../../shared/chat/chat.js'
import type { CredentialInfo } from '../../shared/credentials/credentials.js'
import type { ChromeColors, CredentialStatus, ElectronApi } from '../../shared/ipc/ipc-api.js'
import type {
  ModelProvidersState,
  ProviderDraft,
} from '../../shared/providers/model-provider-schema.js'
import type { FileState, Settings, SettingsPatch } from '../../shared/settings/settings-schema.js'
import { ipcRenderer, contextBridge, type IpcRendererEvent } from 'electron'

// Allowlist for the renderer: exposing `ipcRenderer` itself would hand it every ipcMain channel
const subscribe = <T>(channel: string, callback: (payload: T) => void) => {
  const listener = (_event: IpcRendererEvent, payload: T) => callback(payload)
  ipcRenderer.on(channel, listener)
  return () => ipcRenderer.off(channel, listener)
}

// The annotation is the contract: a channel that changes shape has to change here and in
// shared/ipc/ipc-api.ts at the same time.
const api: ElectronApi = {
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
    containers: () => ipcRenderer.invoke('chat:containers') as Promise<ChatContainer[]>,
    addContainer: (kind: 'folder' | 'workspace') =>
      ipcRenderer.invoke('chat:addContainer', kind) as Promise<ChatContainer | null>,
    removeContainer: (id: string) =>
      ipcRenderer.invoke('chat:removeContainer', id) as Promise<void>,
    renameContainer: (id: string, name: string) =>
      ipcRenderer.invoke('chat:renameContainer', id, name) as Promise<ChatContainer>,
    catalog: () => ipcRenderer.invoke('chat:catalog') as Promise<ModelCatalog>,
    get: (id: string) => ipcRenderer.invoke('chat:get', id) as Promise<ChatSessionState | null>,
    markRead: (id: string) => ipcRenderer.invoke('chat:markRead', id) as Promise<void>,
    setActive: (id: string | null) => ipcRenderer.send('chat:setActive', id),
    draft: (id: string) => ipcRenderer.invoke('chat:draft', id) as Promise<ChatDraft | null>,
    saveDraftModel: (id: string, containerId: string, model: ChatModelRef) =>
      ipcRenderer.invoke('chat:saveDraftModel', id, containerId, model) as Promise<void>,
    saveDraftText: (id: string, text: string) =>
      ipcRenderer.invoke('chat:saveDraftText', id, text) as Promise<void>,
    start: (
      id: string,
      containerId: string,
      model: ChatModelRef,
      effort: ChatThinkingLevel,
      text: string,
    ) =>
      ipcRenderer.invoke(
        'chat:start',
        id,
        containerId,
        model,
        effort,
        text,
      ) as Promise<ChatSessionState>,
    send: (id: string, text: string) =>
      ipcRenderer.invoke('chat:send', id, text) as Promise<ChatSessionState>,
    abort: (id: string) => ipcRenderer.invoke('chat:abort', id) as Promise<boolean>,
    setModel: (id: string, model: ChatModelRef) =>
      ipcRenderer.invoke('chat:setModel', id, model) as Promise<ChatSessionState>,
    setEffort: (id: string, effort: ChatThinkingLevel) =>
      ipcRenderer.invoke('chat:setEffort', id, effort) as Promise<ChatSessionState>,
    renameSession: (id: string, title: string) =>
      ipcRenderer.invoke('chat:renameSession', id, title) as Promise<void>,
    archive: (id: string) => ipcRenderer.invoke('chat:archive', id) as Promise<void>,
    unarchive: (id: string) => ipcRenderer.invoke('chat:unarchive', id) as Promise<void>,
    deleteChat: (id: string) => ipcRenderer.invoke('chat:delete', id) as Promise<void>,
    onEvent: (callback: (event: ChatEvent) => void) => subscribe('chat:event', callback),
  },
}

contextBridge.exposeInMainWorld('electronAPI', api)
