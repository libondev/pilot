import type { Agent, AgentRow } from '../../shared/agents/profile.js'
import type { UpdateCheck } from '../../shared/app/updates.js'
import type {
  ChatBackgroundChange,
  ChatBackgroundProcess,
} from '../../shared/background/process.js'
import type {
  ChatAbortMode,
  ChatAgentRef,
  ChatAnswers,
  ChatApprovalDecision,
  ChatCompactionOutcome,
  ChatContainer,
  ChatDraft,
  ChatDraftImage,
  ChatEffortLevel,
  ChatEvent,
  ChatImage,
  ChatLimitDecision,
  ChatMessagePage,
  ChatModelRef,
  ChatPromptInfo,
  ChatQueuedPromptContent,
  ChatRollbackOutcome,
  ChatRollbackPreview,
  ChatRollbackRestore,
  ChatSessionRef,
  ChatSessionState,
  ChatSessionSummary,
  ChatSubagentSummary,
  ChatUsageOverview,
  ChatUsageRow,
  ChatModelCatalog,
  SharedBoardEntry,
  SharedNote,
  WorkspaceRoot,
} from '../../shared/chat/chat.js'
import type { MentionFile } from '../../shared/chat/file-mention.js'
import type { SubagentTimeline } from '../../shared/chat/subagent-activity.js'
import type {
  CommandRow,
  CommandSourceInfo,
  CommandTemplate,
} from '../../shared/commands/commands.js'
import type { FilePreviewResult } from '../../shared/files/file-preview.js'
import type {
  GitDiscardResult,
  GitFileRequest,
  GitFileText,
  GitUnstaged,
  GitWorkspaceChanges,
} from '../../shared/git/changes.js'
import type {
  HookConfig,
  HookInput,
  HookNotice,
  HookRunRecord,
  HookState,
  HookTrustedRoot,
} from '../../shared/hooks/types.js'
import type { AgentUiCall, AgentUiReply } from '../../shared/ipc/agent-ui.js'
import type {
  BrowserPanelState,
  ChromeColors,
  ContextMenuText,
  CredentialStatus,
  ElectronApi,
  QuitPromptText,
  TrayText,
  TurnFileBefore,
} from '../../shared/ipc/ipc-api.js'
import type { McpServerDraft, McpState } from '../../shared/mcp/mcp-schema.js'
import type {
  ModelCatalogEntry,
  ModelCatalogLookupRequest,
} from '../../shared/providers/model-catalog.js'
import type {
  ModelListRequest,
  ModelProviderListResult,
  ModelProvidersState,
  ModelProviderTestResult,
  ProviderDraft,
  RemoteModel,
} from '../../shared/providers/model-provider-schema.js'
import type { InstructionChain, InstructionFileInfo } from '../../shared/settings/instructions.js'
import type { FileState, Settings, SettingsPatch } from '../../shared/settings/settings-schema.js'
import type {
  RemoteSkillCatalog,
  SkillExpandRequest,
  SkillInstallRequest,
  SkillRow,
} from '../../shared/settings/skills.js'
import type { SettingsWorkspace } from '../../shared/settings/workspaces.js'
import type { Squad, SquadRow } from '../../shared/squads/squad.js'
import type { ToolInfo } from '../../shared/tools/tool-catalog.js'
import type { WebFetchProviderId } from '../../shared/tools/web-fetch.js'
import type { WebSearchProviderId } from '../../shared/tools/web-search.js'
import type {
  AddContainerByLocationRequest,
  CodespaceListing,
  CodespaceTarget,
  ConnectionId,
  ConnectionOverview,
  RemoteDirectoryResult,
  SaveSshConnectionRequest,
  SshHostKeyInfo,
  WorkspaceLocation,
  WslDistroListing,
} from '../../shared/workspace/connections.js'
import { ipcRenderer, contextBridge, webUtils, type IpcRendererEvent } from 'electron'
import { ipcChannels } from '../../shared/ipc/channels.js'

// Allowlist for the renderer: exposing `ipcRenderer` itself would hand it every ipcMain channel.
// Components subscribe by the dozen (every composer, panel and list), so each channel keeps one
// `ipcRenderer` listener and fans out here, below Node's per-emitter listener limit.
type Channel = { callbacks: Set<(payload: never) => void>; detach: () => void }

const channels = new Map<string, Channel>()

const subscribe = <T>(channel: string, callback: (payload: T) => void) => {
  let entry = channels.get(channel)

  if (!entry) {
    const callbacks = new Set<(payload: never) => void>()
    const listener = (_event: IpcRendererEvent, payload: unknown) => {
      for (const fn of callbacks) {
        fn(payload as never)
      }
    }

    ipcRenderer.on(channel, listener)
    entry = { callbacks, detach: () => ipcRenderer.off(channel, listener) }
    channels.set(channel, entry)
  }

  const joined = entry
  const fn = callback as (payload: never) => void

  joined.callbacks.add(fn)

  return () => {
    joined.callbacks.delete(fn)

    if (joined.callbacks.size === 0 && channels.get(channel) === joined) {
      joined.detach()
      channels.delete(channel)
    }
  }
}

const invoke = <T>(channel: string, ...args: unknown[]) =>
  ipcRenderer.invoke(channel, ...args) as Promise<T>

const send = (channel: string, ...args: unknown[]) => ipcRenderer.send(channel, ...args)

const api: ElectronApi = {
  app: {
    version: () => invoke<string>(ipcChannels.app.version),
    checkUpdate: () => invoke<UpdateCheck>(ipcChannels.app.checkUpdate),
  },
  setChromeColors: (colors: ChromeColors) => send(ipcChannels.window.setChromeColors, colors),
  setTrayText: (text: TrayText) => send(ipcChannels.window.setTrayText, text),
  setContextMenuText: (text: ContextMenuText) => send(ipcChannels.window.setContextMenuText, text),
  setQuitText: (text: QuitPromptText) => send(ipcChannels.window.setQuitText, text),
  // The path has to be read here: the renderer is sandboxed and a `File` carries none it can see
  getPathForFile: (file: File) => webUtils.getPathForFile(file),
  browser: {
    current: () => invoke<BrowserPanelState>(ipcChannels.browser.current),
    open: () => invoke<BrowserPanelState>(ipcChannels.browser.open),
    show: () => invoke<BrowserPanelState>(ipcChannels.browser.show),
    go: (url: string, options?: { own?: boolean }) =>
      invoke<BrowserPanelState>(ipcChannels.browser.go, url, options),
    back: () => invoke<BrowserPanelState>(ipcChannels.browser.back),
    forward: () => invoke<BrowserPanelState>(ipcChannels.browser.forward),
    reload: () => invoke<BrowserPanelState>(ipcChannels.browser.reload),
    stop: () => invoke<void>(ipcChannels.browser.stop),
    select: (tab: string) => invoke<BrowserPanelState>(ipcChannels.browser.select, tab),
    close: (tab: string) => invoke<BrowserPanelState>(ipcChannels.browser.close, tab),
    share: (tab: string) => invoke<BrowserPanelState>(ipcChannels.browser.share, tab),
    attach: (tab: string, webContentsId: number) =>
      send(ipcChannels.browser.attach, tab, webContentsId),
    setVisible: (visible: boolean) => send(ipcChannels.browser.visible, visible),
    onState: (callback: (state: BrowserPanelState) => void) =>
      subscribe(ipcChannels.browser.state, callback),
    onReveal: (callback: (tab: string) => void) => subscribe(ipcChannels.browser.reveal, callback),
  },
  cli: {
    status: () => invoke<boolean>(ipcChannels.cli.status),
    install: () => invoke<void>(ipcChannels.cli.install),
    uninstall: () => invoke<void>(ipcChannels.cli.uninstall),
  },
  connections: {
    list: () => invoke<ConnectionOverview[]>(ipcChannels.connections.list),
    onChange: (callback: (overviews: ConnectionOverview[]) => void) =>
      subscribe(ipcChannels.connections.changed, callback),
    distros: () => invoke<WslDistroListing>(ipcChannels.connections.distros),
    ensure: (id: string) => invoke<ConnectionOverview>(ipcChannels.connections.ensure, id),
    ensureWsl: (distro: string) =>
      invoke<ConnectionOverview>(ipcChannels.connections.ensureWsl, distro),
    codespaces: () => invoke<CodespaceListing>(ipcChannels.connections.codespaces),
    ensureCodespace: (target: CodespaceTarget) =>
      invoke<ConnectionOverview>(ipcChannels.connections.ensureCodespace, target),
    codespaceFolder: (codespace: string) =>
      invoke<string>(ipcChannels.connections.codespaceFolder, codespace),
    startCodespace: (id: string) => invoke<void>(ipcChannels.connections.startCodespace, id),
    stopCodespace: (id: string) => invoke<void>(ipcChannels.connections.stopCodespace, id),
    disconnect: (id: string) => invoke<void>(ipcChannels.connections.disconnect, id),
    saveSsh: (request: SaveSshConnectionRequest) =>
      invoke<ConnectionOverview>(ipcChannels.connections.saveSsh, request),
    sshHostKey: (id: string) => invoke<SshHostKeyInfo>(ipcChannels.connections.sshHostKey, id),
    trustSshHost: (id: string) => invoke<void>(ipcChannels.connections.trustSshHost, id),
    pickKey: () => invoke<string>(ipcChannels.connections.pickKey),
    listDirs: (location: WorkspaceLocation) =>
      invoke<RemoteDirectoryResult>(ipcChannels.connections.listDirs, location),
  },
  settings: {
    get: () => invoke<FileState<Settings>>(ipcChannels.settings.get),
    // Only ever a patch; sending the whole document would overwrite the CLI's concurrent change
    update: (patch: SettingsPatch) => invoke<void>(ipcChannels.settings.update, patch),
    pickFolder: () => invoke<string>(ipcChannels.settings.pickFolder),
    downloadsDir: () => invoke<string>(ipcChannels.settings.downloadsDir),
    onChange: (callback: (state: FileState<Settings>) => void) =>
      subscribe(ipcChannels.settings.changed, callback),
  },
  log: {
    error: (message: string, detail?: string) => send(ipcChannels.log.error, message, detail),
    openFolder: () => invoke<void>(ipcChannels.log.openFolder),
  },
  tools: {
    list: () => invoke<ToolInfo[]>(ipcChannels.tools.list),
    saveSearchKey: (provider: WebSearchProviderId, apiKey: string) =>
      invoke<void>(ipcChannels.tools.searchKey, provider, apiKey),
    saveFetchKey: (provider: WebFetchProviderId, apiKey: string) =>
      invoke<void>(ipcChannels.tools.fetchKey, provider, apiKey),
  },
  ui: {
    onCall: (callback: (call: AgentUiCall) => void) => subscribe(ipcChannels.ui.call, callback),
    reply: (reply: AgentUiReply) => send(ipcChannels.ui.reply, reply),
  },
  mcp: {
    get: () => invoke<McpState>(ipcChannels.mcp.get),
    save: (draft: McpServerDraft) => invoke<McpState>(ipcChannels.mcp.save, draft),
    delete: (id: string) => invoke<McpState>(ipcChannels.mcp.delete, id),
    restart: (id: string) => invoke<McpState>(ipcChannels.mcp.restart, id),
    authorize: (id: string) => invoke<McpState>(ipcChannels.mcp.authorize, id),
    onChange: (callback: (state: McpState) => void) => subscribe(ipcChannels.mcp.changed, callback),
  },
  background: {
    list: (sessionId: string) =>
      invoke<ChatBackgroundProcess[]>(ipcChannels.background.list, sessionId),
    stop: (id: string) => invoke<void>(ipcChannels.background.stop, id),
    onChange: (callback: (change: ChatBackgroundChange) => void) =>
      subscribe(ipcChannels.background.changed, callback),
  },
  hooks: {
    get: () => invoke<FileState<HookState>>(ipcChannels.hooks.get),
    save: (config: HookConfig) => invoke<FileState<HookState>>(ipcChannels.hooks.save, config),
    onChange: (callback: (state: FileState<HookState>) => void) =>
      subscribe(ipcChannels.hooks.changed, callback),
    onRecord: (callback: (records: HookRunRecord[]) => void) =>
      subscribe(ipcChannels.hooks.records, callback),
    onNotice: (callback: (notice: HookNotice) => void) =>
      subscribe(ipcChannels.hooks.notice, callback),
    clearRecords: () => invoke<FileState<HookState>>(ipcChannels.hooks.clearRecords),
    trust: (root: HookTrustedRoot) => invoke<FileState<HookState>>(ipcChannels.hooks.trust, root),
    untrust: (root: HookTrustedRoot) =>
      invoke<FileState<HookState>>(ipcChannels.hooks.untrust, root),
    test: (id: string, handlerIndex: number, sample: HookInput) =>
      invoke<HookRunRecord>(ipcChannels.hooks.test, id, handlerIndex, sample),
    expandPrompt: (text: string) =>
      invoke<{ text: string; blockReason?: string }>(ipcChannels.hooks.expandPrompt, text),
  },
  instructions: {
    pick: () => invoke<string[]>(ipcChannels.instructions.pick),
    inspect: (paths: string[]) =>
      invoke<InstructionFileInfo[]>(ipcChannels.instructions.inspect, paths),
    discovered: (workspaces: SettingsWorkspace[]) =>
      invoke<InstructionChain[]>(ipcChannels.instructions.discovered, workspaces),
  },
  sources: {
    trash: (path: string) => invoke<void>(ipcChannels.sources.trash, path),
  },
  skills: {
    pick: () => invoke<{ picked: string[]; refused: string[] }>(ipcChannels.skills.pick),
    list: (workspaces: SettingsWorkspace[]) =>
      invoke<SkillRow[]>(ipcChannels.skills.list, workspaces),
    discoverable: (path: string, discoverable: boolean) =>
      invoke<void>(ipcChannels.skills.discoverable, path, discoverable),
    delete: (path: string, workspaces: SettingsWorkspace[]) =>
      invoke<void>(ipcChannels.skills.delete, path, workspaces),
    /** The message `/name` sends, read whole in the app: a skill that cannot be read never reaches a run. */
    expand: (request: SkillExpandRequest) =>
      invoke<{ text: string }>(ipcChannels.skills.expand, request),
    preview: (source: string) => invoke<RemoteSkillCatalog>(ipcChannels.skills.preview, source),
    install: (request: SkillInstallRequest) => invoke<void>(ipcChannels.skills.install, request),
  },
  agents: {
    list: (workspaces: SettingsWorkspace[]) =>
      invoke<AgentRow[]>(ipcChannels.agents.list, workspaces),
    save: (path: string, agent: Agent) => invoke<AgentRow>(ipcChannels.agents.save, path, agent),
    create: (agent: Agent, workspace: SettingsWorkspace | null) =>
      invoke<AgentRow>(ipcChannels.agents.create, agent, workspace),
    delete: (path: string) => invoke<void>(ipcChannels.agents.delete, path),
    open: (path: string) => invoke<void>(ipcChannels.agents.open, path),
    onChange: (callback: () => void) => subscribe(ipcChannels.agents.changed, callback),
  },
  squads: {
    list: (workspaces: SettingsWorkspace[]) =>
      invoke<SquadRow[]>(ipcChannels.squads.list, workspaces),
    save: (path: string, squad: Squad) => invoke<SquadRow>(ipcChannels.squads.save, path, squad),
    create: (squad: Squad, workspace: SettingsWorkspace | null) =>
      invoke<SquadRow>(ipcChannels.squads.create, squad, workspace),
    delete: (path: string) => invoke<void>(ipcChannels.squads.delete, path),
    open: (path: string) => invoke<void>(ipcChannels.squads.open, path),
    onChange: (callback: () => void) => subscribe(ipcChannels.squads.changed, callback),
  },
  commands: {
    list: (roots: readonly WorkspaceLocation[]) =>
      invoke<CommandTemplate[]>(ipcChannels.commands.list, roots),
    all: (workspaces: SettingsWorkspace[]) =>
      invoke<CommandRow[]>(ipcChannels.commands.all, workspaces),
    pick: () => invoke<string[]>(ipcChannels.commands.pick),
    inspect: (paths: string[]) => invoke<CommandSourceInfo[]>(ipcChannels.commands.inspect, paths),
  },
  files: {
    search: (roots: WorkspaceRoot[], query: string) =>
      invoke<MentionFile[]>(ipcChannels.files.search, roots, query),
    mention: (paths: string[], connectionId?: ConnectionId) =>
      invoke<string[]>(ipcChannels.files.mention, paths, connectionId),
    read: (path: string, connectionId?: ConnectionId) =>
      invoke<FilePreviewResult>(ipcChannels.files.read, path, connectionId),
    reveal: (path: string, connectionId?: ConnectionId) =>
      invoke<void>(ipcChannels.files.reveal, path, connectionId),
    pick: () => invoke<string>(ipcChannels.files.pick),
    pickMany: () => invoke<string[]>(ipcChannels.files.pickMany),
    image: (path: string, connectionId?: ConnectionId) =>
      invoke<ChatImage | null>(ipcChannels.files.image, path, connectionId),
    fetchImage: (url: string) => invoke<ChatImage | null>(ipcChannels.files.fetchImage, url),
  },
  git: {
    changes: (containerId: string) =>
      invoke<GitWorkspaceChanges>(ipcChannels.git.changes, containerId),
    file: (project: string, change: GitFileRequest) =>
      invoke<GitFileText>(ipcChannels.git.file, project, change),
    unstaged: (containerId: string) => invoke<GitUnstaged>(ipcChannels.git.unstaged, containerId),
    discardUnstaged: (containerId: string) =>
      invoke<GitDiscardResult>(ipcChannels.git.discardUnstaged, containerId),
  },
  credentials: {
    status: () => invoke<CredentialStatus>(ipcChannels.credentials.status),
  },
  models: {
    get: () => invoke<ModelProvidersState>(ipcChannels.models.get),
    save: (draft: ProviderDraft) => invoke<ModelProvidersState>(ipcChannels.models.save, draft),
    setDisabled: (id: string, disabled: boolean) =>
      invoke<ModelProvidersState>(ipcChannels.models.setDisabled, id, disabled),
    delete: (id: string) => invoke<ModelProvidersState>(ipcChannels.models.delete, id),
    test: (id: string) => invoke<ModelProviderTestResult>(ipcChannels.models.test, id),
    list: (request: ModelListRequest) =>
      invoke<ModelProviderListResult>(ipcChannels.models.list, request),
    cached: (providerId: string) => invoke<RemoteModel[]>(ipcChannels.models.cached, providerId),
    lookup: (request: ModelCatalogLookupRequest) =>
      invoke<(ModelCatalogEntry | null)[]>(ipcChannels.models.lookup, request),
    onChange: (callback: (state: ModelProvidersState) => void) =>
      subscribe(ipcChannels.models.changed, callback),
    onCatalogUpdated: (callback: () => void) =>
      subscribe(ipcChannels.models.catalogUpdated, callback),
  },
  chat: {
    list: () => invoke<ChatSessionSummary[]>(ipcChannels.chat.list),
    listSubagents: (parentSessionId: string) =>
      invoke<ChatSubagentSummary[]>(ipcChannels.chat.listSubagents, parentSessionId),
    subagentTimeline: (sessionId: string) =>
      invoke<SubagentTimeline>(ipcChannels.chat.subagentTimeline, sessionId),
    subagentUsage: (sessionId: string) =>
      invoke<ChatUsageRow[]>(ipcChannels.chat.subagentUsage, sessionId),
    sharedNotes: (sessionId: string) =>
      invoke<SharedNote[]>(ipcChannels.chat.sharedNotes, sessionId),
    saveSharedNote: (sessionId: string, name: string, content: string) =>
      invoke<SharedNote>(ipcChannels.chat.saveSharedNote, sessionId, name, content),
    renameSharedNote: (sessionId: string, oldName: string, nextName: string) =>
      invoke<SharedNote>(ipcChannels.chat.renameSharedNote, sessionId, oldName, nextName),
    deleteSharedNote: (sessionId: string, name: string) =>
      invoke<boolean>(ipcChannels.chat.deleteSharedNote, sessionId, name),
    sharedBoard: (sessionId: string, fromSeq?: number) =>
      invoke<SharedBoardEntry[]>(ipcChannels.chat.sharedBoard, sessionId, fromSeq),
    usageOverview: () => invoke<ChatUsageOverview>(ipcChannels.chat.usageOverview),
    containers: () => invoke<ChatContainer[]>(ipcChannels.chat.containers),
    addContainer: (kind: 'folder' | 'workspace') =>
      invoke<ChatContainer | null>(ipcChannels.chat.addContainer, kind),
    addContainerPath: (path: string) =>
      invoke<ChatContainer | null>(ipcChannels.chat.addContainerPath, path),
    addContainerByLocation: (request: AddContainerByLocationRequest) =>
      invoke<ChatContainer>(ipcChannels.chat.addContainerByLocation, request),
    addContainerRoot: (id: string) =>
      invoke<ChatContainer | null>(ipcChannels.chat.addContainerRoot, id),
    addContainerRootByLocation: (id: string, location: WorkspaceLocation) =>
      invoke<ChatContainer>(ipcChannels.chat.addContainerRootByLocation, id, location),
    removeContainerRoot: (id: string, index: number) =>
      invoke<ChatContainer>(ipcChannels.chat.removeContainerRoot, id, index),
    removeContainer: (id: string) => invoke<void>(ipcChannels.chat.removeContainer, id),
    renameContainer: (id: string, name: string) =>
      invoke<ChatContainer>(ipcChannels.chat.renameContainer, id, name),
    catalog: () => invoke<ChatModelCatalog>(ipcChannels.chat.catalog),
    get: (id: string) => invoke<ChatSessionState | null>(ipcChannels.chat.get, id),
    earlier: (id: string, beforeSeq: number) =>
      invoke<ChatMessagePage>(ipcChannels.chat.earlier, id, beforeSeq),
    toolCalls: (id: string) => invoke<number>(ipcChannels.chat.toolCalls, id),
    prompt: (id: string) => invoke<ChatPromptInfo | null>(ipcChannels.chat.prompt, id),
    image: (messageId: string, partId: string) =>
      invoke<ChatImage | null>(ipcChannels.chat.image, messageId, partId),
    imageThumb: (messageId: string, partId: string) =>
      invoke<ChatImage | null>(ipcChannels.chat.imageThumb, messageId, partId),
    saveImage: (messageId: string, partId: string) =>
      invoke<boolean>(ipcChannels.chat.saveImage, messageId, partId),
    copyImage: (messageId: string, partId: string) =>
      invoke<boolean>(ipcChannels.chat.copyImage, messageId, partId),
    regenerateImage: (messageId: string, partId: string) =>
      invoke<void>(ipcChannels.chat.regenerateImage, messageId, partId),
    cancelImageRegeneration: (messageId: string, partId: string) =>
      invoke<void>(ipcChannels.chat.cancelImageRegeneration, messageId, partId),
    markRead: (id: string) => invoke<void>(ipcChannels.chat.markRead, id),
    setActive: (id: string | null) => send(ipcChannels.chat.setActive, id),
    draft: (id: string) => invoke<ChatDraft | undefined>(ipcChannels.chat.draft, id),
    saveDraft: (
      id: string,
      html: string,
      containerId: string,
      agentId?: string | null,
      model?: ChatModelRef | null,
      squadId?: string | null,
    ) => invoke<void>(ipcChannels.chat.saveDraft, id, html, containerId, agentId, model, squadId),
    draftImages: (id: string) => invoke<ChatDraftImage[]>(ipcChannels.chat.draftImages, id),
    saveDraftImages: (id: string, images: readonly ChatDraftImage[]) =>
      invoke<void>(ipcChannels.chat.saveDraftImages, id, images),
    start: (
      id: string,
      containerId: string,
      agentId: string | null,
      model: ChatModelRef,
      effort: ChatEffortLevel,
      text: string,
      images: readonly ChatImage[],
      display?: string,
      sessionRefs?: readonly ChatSessionRef[],
      squadId?: string | null,
      agentRefs?: readonly ChatAgentRef[],
    ) =>
      invoke<ChatSessionState>(
        ipcChannels.chat.start,
        id,
        containerId,
        agentId,
        model,
        effort,
        text,
        images,
        display,
        sessionRefs,
        squadId,
        agentRefs,
      ),
    send: (
      id: string,
      text: string,
      images: readonly ChatImage[],
      display?: string,
      sessionRefs?: readonly ChatSessionRef[],
      agentRefs?: readonly ChatAgentRef[],
    ) =>
      invoke<ChatSessionState>(
        ipcChannels.chat.send,
        id,
        text,
        images,
        display,
        sessionRefs,
        agentRefs,
      ),
    enqueue: (
      id: string,
      text: string,
      images: readonly ChatImage[],
      display?: string,
      sessionRefs?: readonly ChatSessionRef[],
      agentRefs?: readonly ChatAgentRef[],
    ) => invoke<void>(ipcChannels.chat.enqueue, id, text, images, display, sessionRefs, agentRefs),
    steer: (
      id: string,
      text: string,
      images: readonly ChatImage[],
      display?: string,
      sessionRefs?: readonly ChatSessionRef[],
      agentRefs?: readonly ChatAgentRef[],
    ) => invoke<boolean>(ipcChannels.chat.steer, id, text, images, display, sessionRefs, agentRefs),
    removeQueued: (id: string, promptId: string) =>
      invoke<void>(ipcChannels.chat.removeQueued, id, promptId),
    takeQueued: (id: string, promptId: string) =>
      invoke<ChatQueuedPromptContent | null>(ipcChannels.chat.takeQueued, id, promptId),
    sendQueuedNow: (id: string, promptId: string) =>
      invoke<boolean>(ipcChannels.chat.sendQueuedNow, id, promptId),
    regenerate: (id: string) => invoke<ChatSessionState>(ipcChannels.chat.regenerate, id),
    continueReply: (id: string) => invoke<ChatSessionState>(ipcChannels.chat.continueReply, id),
    switchVariant: (id: string, messageId: string, direction: -1 | 1) =>
      invoke<void>(ipcChannels.chat.switchVariant, id, messageId, direction),
    exportChat: (id: string) => invoke<string | null>(ipcChannels.chat.exportChat, id),
    importChat: (fallbackTitle: string) =>
      invoke<string | null>(ipcChannels.chat.importChat, fallbackTitle),
    editResend: (
      id: string,
      messageId: string,
      text: string,
      images: readonly ChatImage[],
      display?: string,
      sessionRefs?: readonly ChatSessionRef[],
      agentRefs?: readonly ChatAgentRef[],
    ) =>
      invoke<ChatSessionState>(
        ipcChannels.chat.editResend,
        id,
        messageId,
        text,
        images,
        display,
        sessionRefs,
        agentRefs,
      ),
    rollback: (
      id: string,
      messageId: string,
      restore: ChatRollbackRestore,
      confirmation?: string,
    ) =>
      invoke<ChatRollbackOutcome>(ipcChannels.chat.rollback, id, messageId, restore, confirmation),
    rollbackPreview: (id: string, messageId: string) =>
      invoke<ChatRollbackPreview | null>(ipcChannels.chat.rollbackPreview, id, messageId),
    turnBefore: (id: string, seq: number, path: string) =>
      invoke<TurnFileBefore | null>(ipcChannels.chat.turnBefore, id, seq, path),
    abort: (id: string, mode?: ChatAbortMode) => invoke<boolean>(ipcChannels.chat.abort, id, mode),
    compact: (id: string) => invoke<ChatCompactionOutcome>(ipcChannels.chat.compact, id),
    answerQuestion: (requestId: string, answers: ChatAnswers) =>
      invoke<boolean>(ipcChannels.chat.answerQuestion, requestId, answers),
    answerLimit: (requestId: string, decision: ChatLimitDecision) =>
      invoke<boolean>(ipcChannels.chat.answerLimit, requestId, decision),
    answerApproval: (requestId: string, decision: ChatApprovalDecision, remember: boolean) =>
      invoke<boolean>(ipcChannels.chat.answerApproval, requestId, decision, remember),
    setModel: (id: string, model: ChatModelRef) =>
      invoke<ChatSessionState>(ipcChannels.chat.setModel, id, model),
    setEffort: (id: string, effort: ChatEffortLevel) =>
      invoke<ChatSessionState>(ipcChannels.chat.setEffort, id, effort),
    renameSession: (id: string, title: string) =>
      invoke<void>(ipcChannels.chat.renameSession, id, title),
    clearTodos: (id: string) => invoke<void>(ipcChannels.chat.clearTodos, id),
    regenerateTitle: (id: string) => invoke<void>(ipcChannels.chat.regenerateTitle, id),
    archive: (id: string) => invoke<void>(ipcChannels.chat.archive, id),
    duplicate: (id: string, untilSeq?: number) =>
      invoke<{ id: string; state: ChatSessionState; origins: Record<string, string> }>(
        ipcChannels.chat.duplicate,
        id,
        untilSeq,
      ),
    unarchive: (id: string) => invoke<void>(ipcChannels.chat.unarchive, id),
    deleteChat: (id: string) => invoke<void>(ipcChannels.chat.deleteChat, id),
    onEvent: (callback: (event: ChatEvent) => void) => subscribe(ipcChannels.chat.event, callback),
  },
}

contextBridge.exposeInMainWorld('electronAPI', api)
