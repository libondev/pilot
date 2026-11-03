import type {
  ChatAnswers,
  ChatApprovalDecision,
  ChatCompactionOutcome,
  ChatContainer,
  ChatDraft,
  ChatDraftImage,
  ChatEvent,
  ChatImage,
  ChatAgentMode,
  ChatLimitDecision,
  ChatModeInfo,
  ChatModelRef,
  ChatRollbackOutcome,
  ChatRollbackPreview,
  ChatRollbackRestore,
  ChatSessionState,
  ChatSessionSummary,
  ChatThinkingLevel,
  ChatModelCatalog,
  WorkspaceRoot,
} from '../../shared/chat/chat.js'
import type { MentionFile } from '../../shared/chat/file-mention.js'
import type {
  CommandRow,
  CommandSourceInfo,
  CommandTemplate,
} from '../../shared/commands/commands.js'
import type {
  ChromeColors,
  CredentialStatus,
  ElectronApi,
  TrayText,
} from '../../shared/ipc/ipc-api.js'
import type { McpServerDraft, McpState } from '../../shared/mcp/mcp-schema.js'
import type {
  ModelProvidersState,
  ProviderDraft,
} from '../../shared/providers/model-provider-schema.js'
import type { InstructionChain, InstructionFileInfo } from '../../shared/settings/instructions.js'
import type { FileState, Settings, SettingsPatch } from '../../shared/settings/settings-schema.js'
import type { SkillRow, SkillSourceInfo } from '../../shared/settings/skills.js'
import type { SettingsWorkspace } from '../../shared/settings/workspaces.js'
import type { ToolInfo } from '../../shared/tools/tool-catalog.js'
import type { WebSearchProviderId } from '../../shared/tools/web-search.js'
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
  setTrayText: (text: TrayText) => ipcRenderer.send(ipcChannels.window.setTrayText, text),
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
  log: {
    error: (message: string, detail?: string) =>
      ipcRenderer.send(ipcChannels.log.error, message, detail),
    openFolder: () => ipcRenderer.invoke(ipcChannels.log.openFolder) as Promise<void>,
  },
  tools: {
    list: () => ipcRenderer.invoke(ipcChannels.tools.list) as Promise<ToolInfo[]>,
    saveSearchKey: (provider: WebSearchProviderId, apiKey: string) =>
      ipcRenderer.invoke(ipcChannels.tools.searchKey, provider, apiKey) as Promise<void>,
  },
  mcp: {
    get: () => ipcRenderer.invoke(ipcChannels.mcp.get) as Promise<McpState>,
    save: (draft: McpServerDraft) =>
      ipcRenderer.invoke(ipcChannels.mcp.save, draft) as Promise<McpState>,
    delete: (id: string) => ipcRenderer.invoke(ipcChannels.mcp.delete, id) as Promise<McpState>,
    restart: (id: string) => ipcRenderer.invoke(ipcChannels.mcp.restart, id) as Promise<McpState>,
    authorize: (id: string) =>
      ipcRenderer.invoke(ipcChannels.mcp.authorize, id) as Promise<McpState>,
    onChange: (callback: (state: McpState) => void) => subscribe(ipcChannels.mcp.changed, callback),
  },
  instructions: {
    pick: () => ipcRenderer.invoke(ipcChannels.instructions.pick) as Promise<string[]>,
    inspect: (paths: string[]) =>
      ipcRenderer.invoke(ipcChannels.instructions.inspect, paths) as Promise<InstructionFileInfo[]>,
    discovered: (workspaces: SettingsWorkspace[]) =>
      ipcRenderer.invoke(ipcChannels.instructions.discovered, workspaces) as Promise<
        InstructionChain[]
      >,
    reveal: (path: string) =>
      ipcRenderer.invoke(ipcChannels.instructions.reveal, path) as Promise<void>,
  },
  skills: {
    pick: () => ipcRenderer.invoke(ipcChannels.skills.pick) as Promise<string[]>,
    inspect: (paths: string[]) =>
      ipcRenderer.invoke(ipcChannels.skills.inspect, paths) as Promise<SkillSourceInfo[]>,
    list: (workspaces: SettingsWorkspace[]) =>
      ipcRenderer.invoke(ipcChannels.skills.list, workspaces) as Promise<SkillRow[]>,
    discoverable: (path: string, discoverable: boolean) =>
      ipcRenderer.invoke(ipcChannels.skills.discoverable, path, discoverable) as Promise<void>,
    reveal: (path: string) => ipcRenderer.invoke(ipcChannels.skills.reveal, path) as Promise<void>,
  },
  commands: {
    list: (roots: string[]) =>
      ipcRenderer.invoke(ipcChannels.commands.list, roots) as Promise<CommandTemplate[]>,
    all: (workspaces: SettingsWorkspace[]) =>
      ipcRenderer.invoke(ipcChannels.commands.all, workspaces) as Promise<CommandRow[]>,
    pick: () => ipcRenderer.invoke(ipcChannels.commands.pick) as Promise<string[]>,
    inspect: (paths: string[]) =>
      ipcRenderer.invoke(ipcChannels.commands.inspect, paths) as Promise<CommandSourceInfo[]>,
    reveal: (path: string) =>
      ipcRenderer.invoke(ipcChannels.commands.reveal, path) as Promise<void>,
  },
  files: {
    search: (roots: WorkspaceRoot[], query: string) =>
      ipcRenderer.invoke(ipcChannels.files.search, roots, query) as Promise<MentionFile[]>,
    used: (roots: WorkspaceRoot[], path: string) =>
      ipcRenderer.invoke(ipcChannels.files.used, roots, path) as Promise<void>,
    mention: (paths: string[]) =>
      ipcRenderer.invoke(ipcChannels.files.mention, paths) as Promise<string[]>,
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
    image: (messageId: string, partId: string) =>
      ipcRenderer.invoke(ipcChannels.chat.image, messageId, partId) as Promise<ChatImage | null>,
    markRead: (id: string) => ipcRenderer.invoke(ipcChannels.chat.markRead, id) as Promise<void>,
    setActive: (id: string | null) => ipcRenderer.send(ipcChannels.chat.setActive, id),
    draft: (id: string) =>
      ipcRenderer.invoke(ipcChannels.chat.draft, id) as Promise<ChatDraft | undefined>,
    saveDraftText: (id: string, text: string, html: string, containerId: string) =>
      ipcRenderer.invoke(
        ipcChannels.chat.saveDraftText,
        id,
        text,
        html,
        containerId,
      ) as Promise<void>,
    draftImages: (id: string) =>
      ipcRenderer.invoke(ipcChannels.chat.draftImages, id) as Promise<ChatDraftImage[]>,
    saveDraftImages: (id: string, images: readonly ChatDraftImage[]) =>
      ipcRenderer.invoke(ipcChannels.chat.saveDraftImages, id, images) as Promise<void>,
    start: (
      id: string,
      containerId: string,
      model: ChatModelRef,
      effort: ChatThinkingLevel,
      mode: ChatAgentMode,
      text: string,
      images: readonly ChatImage[],
    ) =>
      ipcRenderer.invoke(
        ipcChannels.chat.start,
        id,
        containerId,
        model,
        effort,
        mode,
        text,
        images,
      ) as Promise<ChatSessionState>,
    send: (id: string, text: string, images: readonly ChatImage[]) =>
      ipcRenderer.invoke(ipcChannels.chat.send, id, text, images) as Promise<ChatSessionState>,
    regenerate: (id: string) =>
      ipcRenderer.invoke(ipcChannels.chat.regenerate, id) as Promise<ChatSessionState>,
    editResend: (id: string, messageId: string, text: string, images: readonly ChatImage[]) =>
      ipcRenderer.invoke(
        ipcChannels.chat.editResend,
        id,
        messageId,
        text,
        images,
      ) as Promise<ChatSessionState>,
    rollback: (id: string, messageId: string, restore: ChatRollbackRestore) =>
      ipcRenderer.invoke(
        ipcChannels.chat.rollback,
        id,
        messageId,
        restore,
      ) as Promise<ChatRollbackOutcome>,
    rollbackPreview: (id: string, messageId: string) =>
      ipcRenderer.invoke(
        ipcChannels.chat.rollbackPreview,
        id,
        messageId,
      ) as Promise<ChatRollbackPreview | null>,
    abort: (id: string) => ipcRenderer.invoke(ipcChannels.chat.abort, id) as Promise<boolean>,
    compact: (id: string) =>
      ipcRenderer.invoke(ipcChannels.chat.compact, id) as Promise<ChatCompactionOutcome>,
    answerQuestion: (requestId: string, answers: ChatAnswers) =>
      ipcRenderer.invoke(ipcChannels.chat.answerQuestion, requestId, answers) as Promise<boolean>,
    answerLimit: (requestId: string, decision: ChatLimitDecision) =>
      ipcRenderer.invoke(ipcChannels.chat.answerLimit, requestId, decision) as Promise<boolean>,
    answerApproval: (requestId: string, decision: ChatApprovalDecision, remember: boolean) =>
      ipcRenderer.invoke(
        ipcChannels.chat.answerApproval,
        requestId,
        decision,
        remember,
      ) as Promise<boolean>,
    setModel: (id: string, model: ChatModelRef) =>
      ipcRenderer.invoke(ipcChannels.chat.setModel, id, model) as Promise<ChatSessionState>,
    setEffort: (id: string, effort: ChatThinkingLevel) =>
      ipcRenderer.invoke(ipcChannels.chat.setEffort, id, effort) as Promise<ChatSessionState>,
    setMode: (id: string, mode: ChatAgentMode) =>
      ipcRenderer.invoke(ipcChannels.chat.setMode, id, mode) as Promise<ChatSessionState>,
    modes: () => ipcRenderer.invoke(ipcChannels.chat.modes) as Promise<ChatModeInfo[]>,
    revealMode: (file: string) =>
      ipcRenderer.invoke(ipcChannels.chat.revealMode, file) as Promise<void>,
    openModesFolder: () => ipcRenderer.invoke(ipcChannels.chat.openModesFolder) as Promise<void>,
    refreshContext: (id: string) =>
      ipcRenderer.invoke(ipcChannels.chat.refreshContext, id) as Promise<void>,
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
