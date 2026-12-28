import type { Agent, AgentRow } from '../agents/profile.js'
import type { UpdateCheck } from '../app/updates.js'
import type { ChatBackgroundChange, ChatBackgroundProcess } from '../background/process.js'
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
} from '../chat/chat.js'
import type { MentionFile } from '../chat/file-mention.js'
import type { SubagentTimeline } from '../chat/subagent-activity.js'
import type { CommandRow, CommandSourceInfo, CommandTemplate } from '../commands/commands.js'
import type { CredentialInfo, ProtectorAvailability } from '../credentials/credentials.js'
import type { FilePreviewResult } from '../files/file-preview.js'
import type {
  GitDiscardResult,
  GitFileRequest,
  GitFileText,
  GitUnstaged,
  GitWorkspaceChanges,
} from '../git/changes.js'
import type {
  HookConfig,
  HookInput,
  HookNotice,
  HookRunRecord,
  HookState,
  HookTrustedRoot,
} from '../hooks/types.js'
import type { McpServerDraft, McpState } from '../mcp/mcp-schema.js'
import type { ModelCatalogEntry, ModelCatalogLookupRequest } from '../providers/model-catalog.js'
import type {
  ModelListRequest,
  ModelProviderListResult,
  ModelProvidersState,
  ModelProviderTestResult,
  ProviderDraft,
  RemoteModel,
} from '../providers/model-provider-schema.js'
import type { InstructionChain, InstructionFileInfo } from '../settings/instructions.js'
import type { FileState, Settings, SettingsPatch } from '../settings/settings-schema.js'
import type {
  RemoteSkillCatalog,
  SkillExpandRequest,
  SkillInstallRequest,
  SkillRow,
} from '../settings/skills.js'
import type { SettingsWorkspace } from '../settings/workspaces.js'
import type { Squad, SquadRow } from '../squads/squad.js'
import type { ToolInfo } from '../tools/tool-catalog.js'
import type { WebFetchProviderId } from '../tools/web-fetch.js'
import type { WebSearchProviderId } from '../tools/web-search.js'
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
} from '../workspace/connections.js'
import type { AgentUiCall, AgentUiReply } from './agent-ui.js'

/** Colours painted outside the renderer: the caption strip glyphs, the window background, and the browser page backdrop. */
export type ChromeColors = { backgroundColor: string; symbolColor: string; pageBackground: string }

export type BrowserTabState = {
  tab: string
  url: string
  title: string
  loading: boolean
  canGoBack: boolean
  canGoForward: boolean
  /** Shows as a tab in the right panel. */
  listed: boolean
  /** True when the conversation on screen may act on this page. */
  shared: boolean
}

export type BrowserPanelState = {
  /** The tab whose page is on screen; null when none is selected. */
  active: string | null
  tabs: BrowserTabState[]
  canShare: boolean
}

/** Shared by main process (`will-attach-webview` / `session`) and renderer (`<webview partition>`). */
export const browserPartition = 'persist:pilot-browser'

/** The "before" side of a turn's diff, read from the checkpoint the turn left behind. */
export type TurnFileBefore = {
  /** Null when the turn created the file: there was nothing there to compare against. */
  before: string | null
  /** Something touched the file after the turn, so "current" is not exactly what it left. */
  changedLater: boolean
}

/** The tray menu is painted by the OS, so the renderer sends its text in the active language. */
export type TrayText = { show: string; quit: string }

/** The page's context menu is painted by the OS as well, so it takes the same route. */
export type ContextMenuText = { cut: string; copy: string; paste: string }

/** Native confirmation shown when quitting while Codespaces are still running. */
export type QuitPromptText = {
  title: string
  message: string
  detail: string
  stop: string
  keep: string
  cancel: string
}

/** Caption strip height: the native overlay and the page that paints it must agree on it. */
export const titleBarHeight = 40

export type CredentialStatus = {
  availability: ProtectorAvailability
  entries: CredentialInfo[]
}

/** The surface the preload exposes; `src/vite-env.d.ts` puts it on `window` as optional. */
export type ElectronApi = {
  app: {
    /** The version this build reports, which is the one packaged into it. */
    version: () => Promise<string>
    /** Asks GitHub for the latest release; `failed` when it cannot be reached. */
    checkUpdate: () => Promise<UpdateCheck>
  }
  setChromeColors: (colors: ChromeColors) => void
  setTrayText: (text: TrayText) => void
  setContextMenuText: (text: ContextMenuText) => void
  setQuitText: (text: QuitPromptText) => void
  /** The real path of a dropped file: the only thing a drop hands the page is a `File`. */
  getPathForFile: (file: File) => string
  /** The browser panel; `null` from a window that is not showing it. */
  browser: {
    current: () => Promise<BrowserPanelState>
    /** Opens an empty tab of the user's own and selects it. */
    open: () => Promise<BrowserPanelState>
    /** Reveals the tab of the conversation on screen, if it has one. */
    show: () => Promise<BrowserPanelState>
    /** `own` opens a page of the user's own: a chat link must not replace the conversation's page. */
    go: (url: string, options?: { own?: boolean }) => Promise<BrowserPanelState>
    back: () => Promise<BrowserPanelState>
    forward: () => Promise<BrowserPanelState>
    reload: () => Promise<BrowserPanelState>
    stop: () => Promise<void>
    select: (tab: string) => Promise<BrowserPanelState>
    close: (tab: string) => Promise<BrowserPanelState>
    share: (tab: string) => Promise<BrowserPanelState>
    /** Binds a mounted `<webview>` guest `WebContents` id to its main-process tab. */
    attach: (tab: string, webContentsId: number) => void
    /** Whether the browser panel is currently on screen, used to track background guest tabs. */
    setVisible: (visible: boolean) => void
    onState: (callback: (state: BrowserPanelState) => void) => () => void
    onReveal: (callback: (tab: string) => void) => () => void
  }
  cli: {
    status: () => Promise<boolean>
    install: () => Promise<void>
    uninstall: () => Promise<void>
  }
  connections: {
    list: () => Promise<ConnectionOverview[]>
    onChange: (callback: (overviews: ConnectionOverview[]) => void) => () => void
    /** Whether wsl.exe is available and which distributions it lists. */
    distros: () => Promise<WslDistroListing>
    /** Connects a stored connection; state arrives on onChange and in the reply. */
    ensure: (id: string) => Promise<ConnectionOverview>
    /** Finds or stores the WSL connection for a distribution, then connects it. */
    ensureWsl: (distro: string) => Promise<ConnectionOverview>
    /** Lists the authenticated user's codespaces and their states. */
    codespaces: () => Promise<CodespaceListing>
    /** Finds or stores the codespace connection and connects it. */
    ensureCodespace: (target: CodespaceTarget) => Promise<ConnectionOverview>
    /** Reads the Codespace's workspace folder without connecting; empty when unknown. */
    codespaceFolder: (codespace: string) => Promise<string>
    /** Starts a stopped codespace and waits until it is available. */
    startCodespace: (id: string) => Promise<void>
    /** Stops a running codespace, closes its helper/tunnels and marks it stopped. */
    stopCodespace: (id: string) => Promise<void>
    /** Closes a remote helper session and its tunnels without removing stored configuration. */
    disconnect: (id: string) => Promise<void>
    /** Stores or updates an SSH connection and its secret; never returns the secret. */
    saveSsh: (request: SaveSshConnectionRequest) => Promise<ConnectionOverview>
    /** Fetches the server's public host keys and fingerprints for confirmation. */
    sshHostKey: (id: string) => Promise<SshHostKeyInfo>
    /** Adds the confirmed host keys to known_hosts and reconnects afterwards. */
    trustSshHost: (id: string) => Promise<void>
    /** Picks a private key file on this machine. */
    pickKey: () => Promise<string>
    /** Lists the subdirectories of a remote folder; `~` expands to the connection home. */
    listDirs: (location: WorkspaceLocation) => Promise<RemoteDirectoryResult>
  }
  settings: {
    get: () => Promise<FileState<Settings>>
    update: (patch: SettingsPatch) => Promise<void>
    /** Opens the native folder picker. Empty when the user cancels; the path comes back canonical. */
    pickFolder: () => Promise<string>
    /** The system downloads folder, the default for generated files. */
    downloadsDir: () => Promise<string>
    onChange: (callback: (state: FileState<Settings>) => void) => () => void
  }
  log: {
    /** Fire-and-forget: whatever broke was already handled, so this must not reject. */
    error: (message: string, detail?: string) => void
    openFolder: () => Promise<void>
  }
  tools: {
    list: () => Promise<ToolInfo[]>
    saveSearchKey: (provider: WebSearchProviderId, apiKey: string) => Promise<void>
    saveFetchKey: (provider: WebFetchProviderId, apiKey: string) => Promise<void>
  }
  ui: {
    onCall: (callback: (call: AgentUiCall) => void) => () => void
    reply: (reply: AgentUiReply) => void
  }
  mcp: {
    get: () => Promise<McpState>
    /** Saves a server and (re)connects it. `previousId` renames instead of adding a second entry. */
    save: (draft: McpServerDraft) => Promise<McpState>
    delete: (id: string) => Promise<McpState>
    restart: (id: string) => Promise<McpState>
    /** Opens the browser and completes the OAuth flow; resolves once the server is connected. */
    authorize: (id: string) => Promise<McpState>
    onChange: (callback: (state: McpState) => void) => () => void
  }
  /** Processes started with bash background: true; held in the main process for the app's lifetime. */
  background: {
    list: (sessionId: string) => Promise<ChatBackgroundProcess[]>
    stop: (id: string) => Promise<void>
    onChange: (callback: (change: ChatBackgroundChange) => void) => () => void
  }
  hooks: {
    get: () => Promise<FileState<HookState>>
    /** Writes the user-level hooks.json; project and local files stay read-only here. */
    save: (config: HookConfig) => Promise<FileState<HookState>>
    onChange: (callback: (state: FileState<HookState>) => void) => () => void
    onRecord: (callback: (records: HookRunRecord[]) => void) => () => void
    onNotice: (callback: (notice: HookNotice) => void) => () => void
    clearRecords: () => Promise<FileState<HookState>>
    trust: (root: HookTrustedRoot) => Promise<FileState<HookState>>
    untrust: (root: HookTrustedRoot) => Promise<FileState<HookState>>
    /** Runs one already-saved handler against a sample input; never accepts a command from the renderer. */
    test: (id: string, handlerIndex: number, sample: HookInput) => Promise<HookRunRecord>
    expandPrompt: (text: string) => Promise<{ text: string; blockReason?: string }>
  }
  instructions: {
    pick: () => Promise<string[]>
    /** Size, token estimate and availability of the listed files, in the order they were asked for. */
    inspect: (paths: string[]) => Promise<InstructionFileInfo[]>
    /** Each listed workspace's chain, weakest first; one that discovers nothing is left out. */
    discovered: (workspaces: SettingsWorkspace[]) => Promise<InstructionChain[]>
  }
  sources: {
    /** Moves a listed instruction, skill or command source to the system trash; an unlisted path is refused. */
    trash: (path: string) => Promise<void>
  }
  skills: {
    /** Skill folders the user picked, plus the ones that hold no SKILL.md, so the page can say why. */
    pick: () => Promise<{ picked: string[]; refused: string[] }>
    /** Shared skills first (`workspace: null`), then each workspace's own `.agents/skills`. */
    list: (workspaces: SettingsWorkspace[]) => Promise<SkillRow[]>
    /** `false` lets the model find the skill, `true` keeps it for `/name` only. */
    discoverable: (path: string, discoverable: boolean) => Promise<void>
    /** Moves a listed skill's folder or file to the system trash; a built-in or unlisted path is refused. */
    delete: (path: string, workspaces: SettingsWorkspace[]) => Promise<void>
    /** The message `/name` sends: the body read here, so a failed read is a message the user sees. */
    expand: (request: SkillExpandRequest) => Promise<{ text: string }>
    /** The skills a source offers, without writing anything; several is a list, not an error. */
    preview: (source: string) => Promise<RemoteSkillCatalog>
    /** Installs the chosen skills into `~/.agents/skills` or one workspace's `.agents/skills`. */
    install: (request: SkillInstallRequest) => Promise<void>
  }
  agents: {
    list: (workspaces: SettingsWorkspace[]) => Promise<AgentRow[]>
    save: (path: string, agent: Agent) => Promise<AgentRow>
    create: (agent: Agent, workspace: SettingsWorkspace | null) => Promise<AgentRow>
    delete: (path: string) => Promise<void>
    open: (path: string) => Promise<void>
    onChange: (callback: () => void) => () => void
  }
  squads: {
    list: (workspaces: SettingsWorkspace[]) => Promise<SquadRow[]>
    save: (path: string, squad: Squad) => Promise<SquadRow>
    create: (squad: Squad, workspace: SettingsWorkspace | null) => Promise<SquadRow>
    delete: (path: string) => Promise<void>
    open: (path: string) => Promise<void>
    onChange: (callback: () => void) => () => void
  }
  commands: {
    list: (roots: readonly WorkspaceLocation[]) => Promise<CommandTemplate[]>
    all: (workspaces: SettingsWorkspace[]) => Promise<CommandRow[]>
    pick: () => Promise<string[]>
    inspect: (paths: string[]) => Promise<CommandSourceInfo[]>
  }
  files: {
    /** Files to mention with `@`, best match first; an empty query lists what the roots hold. */
    search: (roots: WorkspaceRoot[], query: string) => Promise<MentionFile[]>
    /** Existing paths on the target connection in a mention's spelling — absolute, `/` separators — in order. */
    mention: (paths: string[], connectionId?: ConnectionId) => Promise<string[]>
    /** The head of a file for the preview panel. */
    read: (path: string, connectionId?: ConnectionId) => Promise<FilePreviewResult>
    /** Opens the file's folder with the file selected. */
    reveal: (path: string, connectionId?: ConnectionId) => Promise<void>
    pick: () => Promise<string>
    pickMany: () => Promise<string[]>
    /** Reads a local or workspace picture for a markdown image reference. */
    image: (path: string, connectionId?: ConnectionId) => Promise<ChatImage | null>
    /** Downloads a picture whose clipboard markup pointed at a remote URL. */
    fetchImage: (url: string) => Promise<ChatImage | null>
  }
  git: {
    /** Every changed file of the container's roots, grouped per root, as HEAD sees the worktree. */
    changes: (containerId: string) => Promise<GitWorkspaceChanges>
    /** Read when the panel opens the file, not with the list. */
    file: (project: string, change: GitFileRequest) => Promise<GitFileText>
    /** The worktree against the index: exactly what discarding unstaged changes would drop. */
    unstaged: (containerId: string) => Promise<GitUnstaged>
    /** Reverts every unstaged change (`git restore --worktree`); staged and untracked stay. */
    discardUnstaged: (containerId: string) => Promise<GitDiscardResult>
  }
  credentials: {
    status: () => Promise<CredentialStatus>
  }
  models: {
    get: () => Promise<ModelProvidersState>
    save: (draft: ProviderDraft) => Promise<ModelProvidersState>
    setDisabled: (id: string, disabled: boolean) => Promise<ModelProvidersState>
    delete: (id: string) => Promise<ModelProvidersState>
    /** One tiny request through the path a chat takes; the answer is the provider's own words. */
    test: (id: string) => Promise<ModelProviderTestResult>
    /** What the endpoint says it serves, asked before the provider may be saved. */
    list: (request: ModelListRequest) => Promise<ModelProviderListResult>
    /** Last manually fetched upstream listing for a saved provider, empty when absent or stale. */
    cached: (providerId: string) => Promise<RemoteModel[]>
    /** Looks up model metadata from the main-process catalog; misses may trigger a cooled-down refresh. */
    lookup: (request: ModelCatalogLookupRequest) => Promise<(ModelCatalogEntry | null)[]>
    onChange: (callback: (state: ModelProvidersState) => void) => () => void
    /** Fires after an on-miss refresh rewrites the local copy, so rows priced as unknown can fill. */
    onCatalogUpdated: (callback: () => void) => () => void
  }
  chat: {
    list: () => Promise<ChatSessionSummary[]>
    listSubagents: (parentSessionId: string) => Promise<ChatSubagentSummary[]>
    subagentTimeline: (sessionId: string) => Promise<SubagentTimeline>
    subagentUsage: (sessionId: string) => Promise<ChatUsageRow[]>
    sharedNotes: (sessionId: string) => Promise<SharedNote[]>
    saveSharedNote: (sessionId: string, name: string, content: string) => Promise<SharedNote>
    renameSharedNote: (sessionId: string, oldName: string, nextName: string) => Promise<SharedNote>
    deleteSharedNote: (sessionId: string, name: string) => Promise<boolean>
    sharedBoard: (sessionId: string, fromSeq?: number) => Promise<SharedBoardEntry[]>
    /** Token and cost totals over every conversation, archived ones included. */
    usageOverview: () => Promise<ChatUsageOverview>
    containers: () => Promise<ChatContainer[]>
    /** Opens the native picker. Null when the user cancels; an already-open path reuses its container. */
    addContainer: (kind: 'folder' | 'workspace') => Promise<ChatContainer | null>
    /** Null when the path names neither a folder nor a `.code-workspace` file. */
    addContainerPath: (path: string) => Promise<ChatContainer | null>
    /** Opens a folder behind an existing connection as a workspace, without the native picker. */
    addContainerByLocation: (request: AddContainerByLocationRequest) => Promise<ChatContainer>
    /** Opens the native folder picker and appends the folder to the container's roots. */
    addContainerRoot: (id: string) => Promise<ChatContainer | null>
    /** Appends a folder behind the container's connection to its roots. */
    addContainerRootByLocation: (id: string, location: WorkspaceLocation) => Promise<ChatContainer>
    /** Drops one root by its position; the folder on disk stays. */
    removeContainerRoot: (id: string, index: number) => Promise<ChatContainer>
    /** Removes the container only: its conversations move to the built-in one. */
    removeContainer: (id: string) => Promise<void>
    /** Renames the container in place. The built-in default one keeps its localized name. */
    renameContainer: (id: string, name: string) => Promise<ChatContainer>
    catalog: () => Promise<ChatModelCatalog>
    get: (id: string) => Promise<ChatSessionState | null>
    /** The finished page just before `beforeSeq`, so the loaded window can grow upward. */
    earlier: (id: string, beforeSeq: number) => Promise<ChatMessagePage>
    /** Tool calls across all finished messages, independent of the loaded window. */
    toolCalls: (id: string) => Promise<number>
    /** The frozen prompt prefix; null for an unknown conversation. */
    prompt: (id: string) => Promise<ChatPromptInfo | null>
    /** The state carries an image part without its bytes; this fills a bubble on first draw. */
    image: (messageId: string, partId: string) => Promise<ChatImage | null>
    /** The small copy a media strip draws; null when the row is gone or the format cannot be decoded. */
    imageThumb: (messageId: string, partId: string) => Promise<ChatImage | null>
    saveImage: (messageId: string, partId: string) => Promise<boolean>
    copyImage: (messageId: string, partId: string) => Promise<boolean>
    /** Re-runs one `generate_image` call and replaces the pictures it returned. */
    regenerateImage: (messageId: string, partId: string) => Promise<void>
    /** Stops the redraw running for one picture. */
    cancelImageRegeneration: (messageId: string, partId: string) => Promise<void>
    markRead: (id: string) => Promise<void>
    /** The conversation a window shows, or null. Only decides whether a finishing reply is unread. */
    setActive: (id: string | null) => void
    /** The draft conversation or unsent text stored under `id`, or undefined when there is neither. */
    draft: (id: string) => Promise<ChatDraft | undefined>
    /** The box as it stands, as mention HTML: the draft itself, chips and text together. */
    saveDraft: (
      id: string,
      html: string,
      containerId: string,
      agentId?: string | null,
      /** The model the first message will use, when an agent applied one to this draft. */
      model?: ChatModelRef | null,
      squadId?: string | null,
    ) => Promise<void>
    /** The pictures of an unsent prompt, kept as files beside the draft rather than in its row. */
    draftImages: (id: string) => Promise<ChatDraftImage[]>
    /** The whole set as the box holds it: files already stored are left alone, the rest are deleted. */
    saveDraftImages: (id: string, images: readonly ChatDraftImage[]) => Promise<void>
    /** Turns the draft into a conversation and starts its first run, atomically. */
    start: (
      id: string,
      containerId: string,
      /** The agent mode picked for this new conversation; null is the built-in behaviour. */
      agentId: string | null,
      model: ChatModelRef,
      effort: ChatEffortLevel,
      /** Empty when the prompt is only images. */
      text: string,
      images: readonly ChatImage[],
      /** The prompt as the box showed it, when a `/` command expanded into something else. */
      display?: string,
      sessionRefs?: readonly ChatSessionRef[],
      squadId?: string | null,
      agentRefs?: readonly ChatAgentRef[],
    ) => Promise<ChatSessionState>
    /**
     * Replies with the state the run started from, its `parts` still empty; it can arrive after the
     * first `delta`, so callers merge it rather than treat it as newer.
     */
    send: (
      id: string,
      text: string,
      images: readonly ChatImage[],
      display?: string,
      sessionRefs?: readonly ChatSessionRef[],
      agentRefs?: readonly ChatAgentRef[],
    ) => Promise<ChatSessionState>
    /** Queues a prompt for the run in flight to end; starts it at once when the conversation is idle. */
    enqueue: (
      id: string,
      text: string,
      images: readonly ChatImage[],
      display?: string,
      sessionRefs?: readonly ChatSessionRef[],
      agentRefs?: readonly ChatAgentRef[],
    ) => Promise<void>
    /**
     * Puts the prompt before anything already queued so the run in flight absorbs it at its next
     * boundary, without an abort. Answers whether a run took the steer.
     */
    steer: (
      id: string,
      text: string,
      images: readonly ChatImage[],
      display?: string,
      sessionRefs?: readonly ChatSessionRef[],
      agentRefs?: readonly ChatAgentRef[],
    ) => Promise<boolean>
    removeQueued: (id: string, promptId: string) => Promise<void>
    /** Removes a queued prompt and hands it back with its pictures, for the box to edit. */
    takeQueued: (id: string, promptId: string) => Promise<ChatQueuedPromptContent | null>
    /** Moves one queued prompt to the front and steers with it; answers whether a run took the steer. */
    sendQueuedNow: (id: string, promptId: string) => Promise<boolean>
    regenerate: (id: string) => Promise<ChatSessionState>
    continueReply: (id: string) => Promise<ChatSessionState>
    /** Moves a reply to the archived answer before (-1) or after (1) it; the replace arrives as an event. */
    switchVariant: (id: string, messageId: string, direction: -1 | 1) => Promise<void>
    /** Saves a conversation as JSON; null when the save dialog was closed. */
    exportChat: (id: string) => Promise<string | null>
    importChat: (fallbackTitle: string) => Promise<string | null>
    /** Replaces a prompt with new text, cuts everything after it, and runs it again. */
    editResend: (
      id: string,
      messageId: string,
      text: string,
      images: readonly ChatImage[],
      display?: string,
      sessionRefs?: readonly ChatSessionRef[],
      agentRefs?: readonly ChatAgentRef[],
    ) => Promise<ChatSessionState>
    /** Rewinds the conversation from a prompt and/or the files later turns changed; files first. */
    rollback: (
      id: string,
      messageId: string,
      restore: ChatRollbackRestore,
      confirmation?: string,
    ) => Promise<ChatRollbackOutcome>
    /** What that rollback would do, for the confirmation dialog; null when the prompt is gone. */
    rollbackPreview: (id: string, messageId: string) => Promise<ChatRollbackPreview | null>
    /**
     * `before` is null for a created file, the result null when retention dropped the snapshot, and
     * `changedLater` when the file moved on.
     */
    turnBefore: (id: string, seq: number, path: string) => Promise<TurnFileBefore | null>
    /**
     * Stops the run in flight; `false` when no run took it. `afterThinking` lets the thought being
     * written finish, keeping a replayable thinking block.
     */
    abort: (id: string, mode?: ChatAbortMode) => Promise<boolean>
    /**
     * Folds the oldest part into a summary. Every outcome but `compacted` says why it stopped
     * (nothing to fold, not worth it, the user's stop); a real failure rejects.
     */
    compact: (id: string) => Promise<ChatCompactionOutcome>
    /** Answers the waiting `askUser`; false when the question is no longer pending. */
    answerQuestion: (requestId: string, answers: ChatAnswers) => Promise<boolean>
    /** Lets a run past its tool budget go on, or stops it; false when the pause is gone. */
    answerLimit: (requestId: string, decision: ChatLimitDecision) => Promise<boolean>
    /** `remember` stores an always-allow rule for the call's scope; false when the ask is gone. */
    answerApproval: (
      requestId: string,
      decision: ChatApprovalDecision,
      remember: boolean,
    ) => Promise<boolean>
    setModel: (id: string, model: ChatModelRef) => Promise<ChatSessionState>
    /** How hard the model thinks on the next request; `off` never asks, `default` sends no level. */
    setEffort: (id: string, effort: ChatEffortLevel) => Promise<ChatSessionState>
    renameSession: (id: string, title: string) => Promise<void>
    /** Drops the plan a finished conversation kept; the next run's own list replaces it. */
    clearTodos: (id: string) => Promise<void>
    /** Asks the model for a new short title, even when automatic titles are off. */
    regenerateTitle: (id: string) => Promise<void>
    /** Hides a conversation without deleting it; its messages stay stored. */
    archive: (id: string) => Promise<void>
    unarchive: (id: string) => Promise<void>
    /** Copies a conversation — whole, or up to a message when `untilSeq` is given (a fork). */
    duplicate: (
      id: string,
      untilSeq?: number,
    ) => Promise<{ id: string; state: ChatSessionState; origins: Record<string, string> }>
    deleteChat: (id: string) => Promise<void>
    onEvent: (callback: (event: ChatEvent) => void) => () => void
  }
}
