import type {
  ChatAnswers,
  ChatCompactionOutcome,
  ChatContainer,
  ChatDraft,
  ChatEvent,
  ChatLimitDecision,
  ChatModelRef,
  ChatSessionState,
  ChatSessionSummary,
  ChatThinkingLevel,
  ChatModelCatalog,
} from '../../shared/chat/chat.js'
import type { ChromeColors, CredentialStatus, ElectronApi } from '../../shared/ipc/ipc-api.js'
import type {
  ModelProvidersState,
  ProviderDraft,
} from '../../shared/providers/model-provider-schema.js'
import type { InstructionFileInfo } from '../../shared/settings/instructions.js'
import type { FileState, Settings, SettingsPatch } from '../../shared/settings/settings-schema.js'
import type { ToolInfo } from '../../shared/tools/tool-catalog.js'
import { ipcRenderer, contextBridge, webUtils, type IpcRendererEvent } from 'electron'
import { ipcChannels } from '../../shared/ipc/channels.js'

// Allowlist for the renderer: exposing `ipcRenderer` itself would hand it every ipcMain channel
const subscribe = <T>(channel: string, callback: (payload: T) => void) => {
  const listener = (_event: IpcRendererEvent, payload: T) => callback(payload)
  ipcRenderer.on(channel, listener)
  return () => ipcRenderer.off(channel, listener)
}

// The annotation is the contract: a channel that changes shape has to change here and in
// shared/ipc/ipc-api.ts at the same time. The names come from shared/ipc/channels.ts, so the two
// ends of every channel agree by construction.
const api: ElectronApi = {
  setChromeColors: (colors: ChromeColors) =>
    ipcRenderer.send(ipcChannels.window.setChromeColors, colors),
  // The path has to be read here: the renderer is sandboxed and a `File` carries none it can see
  getPathForFile: (file: File) => webUtils.getPathForFile(file),
  cli: {
    status: () => ipcRenderer.invoke(ipcChannels.cli.status) as Promise<boolean>,
    install: () => ipcRenderer.invoke(ipcChannels.cli.install) as Promise<void>,
    uninstall: () => ipcRenderer.invoke(ipcChannels.cli.uninstall) as Promise<void>,
  },
  settings: {
    get: () => ipcRenderer.invoke(ipcChannels.settings.get) as Promise<FileState<Settings>>,
    // Only ever a patch; sending the whole document would overwrite the CLI's concurrent change
    update: (patch: SettingsPatch) =>
      ipcRenderer.invoke(ipcChannels.settings.update, patch) as Promise<void>,
    onChange: (callback: (state: FileState<Settings>) => void) =>
      subscribe(ipcChannels.settings.changed, callback),
  },
  tools: {
    list: () => ipcRenderer.invoke(ipcChannels.tools.list) as Promise<ToolInfo[]>,
  },
  instructions: {
    pick: () => ipcRenderer.invoke(ipcChannels.instructions.pick) as Promise<string[]>,
    inspect: (paths: string[]) =>
      ipcRenderer.invoke(ipcChannels.instructions.inspect, paths) as Promise<InstructionFileInfo[]>,
    reveal: (path: string) =>
      ipcRenderer.invoke(ipcChannels.instructions.reveal, path) as Promise<void>,
  },
  credentials: {
    status: () => ipcRenderer.invoke(ipcChannels.credentials.status) as Promise<CredentialStatus>,
  },
  models: {
    get: () => ipcRenderer.invoke(ipcChannels.models.get) as Promise<ModelProvidersState>,
    save: (draft: ProviderDraft) =>
      ipcRenderer.invoke(ipcChannels.models.save, draft) as Promise<ModelProvidersState>,
    setDisabled: (id: string, disabled: boolean) =>
      ipcRenderer.invoke(
        ipcChannels.models.setDisabled,
        id,
        disabled,
      ) as Promise<ModelProvidersState>,
    test: (id: string) => ipcRenderer.invoke(ipcChannels.models.test, id) as Promise<void>,
    delete: (id: string) =>
      ipcRenderer.invoke(ipcChannels.models.delete, id) as Promise<ModelProvidersState>,
    onChange: (callback: (state: ModelProvidersState) => void) =>
      subscribe(ipcChannels.models.changed, callback),
  },
  chat: {
    list: () => ipcRenderer.invoke(ipcChannels.chat.list) as Promise<ChatSessionSummary[]>,
    containers: () => ipcRenderer.invoke(ipcChannels.chat.containers) as Promise<ChatContainer[]>,
    addContainer: (kind: 'folder' | 'workspace') =>
      ipcRenderer.invoke(ipcChannels.chat.addContainer, kind) as Promise<ChatContainer | null>,
    addContainerPath: (path: string) =>
      ipcRenderer.invoke(ipcChannels.chat.addContainerPath, path) as Promise<ChatContainer | null>,
    removeContainer: (id: string) =>
      ipcRenderer.invoke(ipcChannels.chat.removeContainer, id) as Promise<void>,
    renameContainer: (id: string, name: string) =>
      ipcRenderer.invoke(ipcChannels.chat.renameContainer, id, name) as Promise<ChatContainer>,
    catalog: () => ipcRenderer.invoke(ipcChannels.chat.catalog) as Promise<ChatModelCatalog>,
    get: (id: string) =>
      ipcRenderer.invoke(ipcChannels.chat.get, id) as Promise<ChatSessionState | null>,
    markRead: (id: string) => ipcRenderer.invoke(ipcChannels.chat.markRead, id) as Promise<void>,
    setActive: (id: string | null) => ipcRenderer.send(ipcChannels.chat.setActive, id),
    draft: (id: string) =>
      ipcRenderer.invoke(ipcChannels.chat.draft, id) as Promise<ChatDraft | undefined>,
    saveDraftText: (id: string, text: string) =>
      ipcRenderer.invoke(ipcChannels.chat.saveDraftText, id, text) as Promise<void>,
    start: (
      id: string,
      containerId: string,
      model: ChatModelRef,
      effort: ChatThinkingLevel,
      text: string,
    ) =>
      ipcRenderer.invoke(
        ipcChannels.chat.start,
        id,
        containerId,
        model,
        effort,
        text,
      ) as Promise<ChatSessionState>,
    send: (id: string, text: string) =>
      ipcRenderer.invoke(ipcChannels.chat.send, id, text) as Promise<ChatSessionState>,
    regenerate: (id: string) =>
      ipcRenderer.invoke(ipcChannels.chat.regenerate, id) as Promise<ChatSessionState>,
    editResend: (id: string, messageId: string, text: string) =>
      ipcRenderer.invoke(
        ipcChannels.chat.editResend,
        id,
        messageId,
        text,
      ) as Promise<ChatSessionState>,
    rollback: (id: string, messageId: string) =>
      ipcRenderer.invoke(ipcChannels.chat.rollback, id, messageId) as Promise<ChatSessionState>,
    abort: (id: string) => ipcRenderer.invoke(ipcChannels.chat.abort, id) as Promise<boolean>,
    compact: (id: string) =>
      ipcRenderer.invoke(ipcChannels.chat.compact, id) as Promise<ChatCompactionOutcome>,
    answerQuestion: (requestId: string, answers: ChatAnswers) =>
      ipcRenderer.invoke(ipcChannels.chat.answerQuestion, requestId, answers) as Promise<boolean>,
    answerLimit: (requestId: string, decision: ChatLimitDecision) =>
      ipcRenderer.invoke(ipcChannels.chat.answerLimit, requestId, decision) as Promise<boolean>,
    setModel: (id: string, model: ChatModelRef) =>
      ipcRenderer.invoke(ipcChannels.chat.setModel, id, model) as Promise<ChatSessionState>,
    setEffort: (id: string, effort: ChatThinkingLevel) =>
      ipcRenderer.invoke(ipcChannels.chat.setEffort, id, effort) as Promise<ChatSessionState>,
    renameSession: (id: string, title: string) =>
      ipcRenderer.invoke(ipcChannels.chat.renameSession, id, title) as Promise<void>,
    archive: (id: string) => ipcRenderer.invoke(ipcChannels.chat.archive, id) as Promise<void>,
    duplicate: (id: string, untilSeq?: number) =>
      ipcRenderer.invoke(ipcChannels.chat.duplicate, id, untilSeq) as Promise<{ id: string }>,
    unarchive: (id: string) => ipcRenderer.invoke(ipcChannels.chat.unarchive, id) as Promise<void>,
    deleteChat: (id: string) =>
      ipcRenderer.invoke(ipcChannels.chat.deleteChat, id) as Promise<void>,
    onEvent: (callback: (event: ChatEvent) => void) => subscribe(ipcChannels.chat.event, callback),
  },
}

contextBridge.exposeInMainWorld('electronAPI', api)
