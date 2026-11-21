import type {
  ChatAbortMode,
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
  ChatModelRef,
  ChatRollbackOutcome,
  ChatRollbackPreview,
  ChatRollbackRestore,
  ChatSessionState,
  ChatSessionSummary,
  ChatModelCatalog,
  WorkspaceRoot,
} from '../chat/chat.js'
import type { MentionFile } from '../chat/file-mention.js'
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
import type { HookConfig, HookInput, HookNotice, HookRunRecord, HookState } from '../hooks/types.js'
import type { McpServerDraft, McpState } from '../mcp/mcp-schema.js'
import type {
  ModelProvidersState,
  ModelProviderTestResult,
  ProviderDraft,
} from '../providers/model-provider-schema.js'
import type { InstructionChain, InstructionFileInfo } from '../settings/instructions.js'
import type { FileState, Settings, SettingsPatch } from '../settings/settings-schema.js'
import type {
  RemoteSkillCatalog,
  SkillInstallRequest,
  SkillRow,
  SkillSourceInfo,
} from '../settings/skills.js'
import type { SettingsWorkspace } from '../settings/workspaces.js'
import type { ToolInfo } from '../tools/tool-catalog.js'
import type { WebFetchProviderId } from '../tools/web-fetch.js'
import type { WebSearchProviderId } from '../tools/web-search.js'
import type { AgentUiCall, AgentUiReply } from './agent-ui.js'

/** Colours painted outside the renderer: the caption strip glyphs and the window background. */
export type ChromeColors = { backgroundColor: string; symbolColor: string }

/** What the browser panel shows about one of its tabs. */
export type BrowserTabState = {
  tab: string
  url: string
  title: string
  loading: boolean
  canGoBack: boolean
  canGoForward: boolean
  /** True when the conversation on screen may act on this page. */
  shared: boolean
}

export type BrowserPanelState = {
  /** The tab whose page is on screen; null when none is selected. */
  active: string | null
  tabs: BrowserTabState[]
  /** Whether there is a conversation to share a tab with. */
  canShare: boolean
}

/** Where the panel's page area is, in the window's own coordinates. */
export type BrowserBounds = { x: number; y: number; width: number; height: number }

/** The "before" side of a turn's diff, read from the checkpoint the turn left behind. */
export type TurnFileBefore = {
  /** Null when the turn created the file: there was nothing there to compare against. */
  before: string | null
  /** Something touched the file after the turn, so "current" is not exactly what it left. */
  changedLater: boolean
}

/**
 * The tray menu is painted by the OS and the main process holds no messages, so the renderer sends its
 * text in the active language.
 */
export type TrayText = { show: string; quit: string }

/** Caption strip height: the native overlay and the page that paints it must agree on it. */
export const titleBarHeight = 40

export type CredentialStatus = {
  availability: ProtectorAvailability
  entries: CredentialInfo[]
}

/**
 * The single surface the preload exposes. It lives here rather than in a hand-written `Window`
 * declaration so the preload implementation, the renderer and the channels cannot drift apart:
 * the preload annotates its object with this type, and the renderer reads it back.
 */
export type ElectronApi = {
  setChromeColors: (colors: ChromeColors) => void
  setTrayText: (text: TrayText) => void
  /** The real path of a dropped file: the only thing a drop hands the page is a `File`. */
  getPathForFile: (file: File) => string
  /** The browser panel; `null` from a window that is not showing it. */
  browser: {
    current: () => Promise<BrowserPanelState>
    /**
     * Navigates the page the panel shows, or opens one when none is. `own` asks for a page of the
     * user's own instead: a link from the chat must not replace the page a conversation is on.
     */
    go: (url: string, options?: { own?: boolean }) => Promise<BrowserPanelState>
    back: () => Promise<BrowserPanelState>
    forward: () => Promise<BrowserPanelState>
    reload: () => Promise<BrowserPanelState>
    stop: () => Promise<void>
    select: (tab: string) => Promise<BrowserPanelState>
    close: (tab: string) => Promise<BrowserPanelState>
    /** Hands a tab to the conversation on screen, or takes it back. */
    share: (tab: string) => Promise<BrowserPanelState>
    /** The page area's rectangle, or null when the panel is hidden. */
    setBounds: (bounds: BrowserBounds | null) => void
    onState: (callback: (state: BrowserPanelState) => void) => () => void
    /** The agent asked for the panel: open it on this tab. */
    onReveal: (callback: (tab: string) => void) => () => void
    onConceal: (callback: () => void) => () => void
  }
  cli: {
    status: () => Promise<boolean>
    install: () => Promise<void>
    uninstall: () => Promise<void>
  }
  settings: {
    get: () => Promise<FileState<Settings>>
    update: (patch: SettingsPatch) => Promise<void>
    /** Opens the native folder picker. Empty when the user cancels; the path comes back canonical. */
    pickFolder: () => Promise<string>
    /** The system downloads folder, the default for files a conversation generates. */
    downloadsDir: () => Promise<string>
    onChange: (callback: (state: FileState<Settings>) => void) => () => void
  }
  log: {
    /**
     * Records a failure the renderer caught itself. Fire-and-forget on purpose: whatever broke has
     * already been handled, and a log call that could reject would become a second failure.
     */
    error: (message: string, detail?: string) => void
    /** Opens the folder holding the log, in the OS file manager. */
    openFolder: () => Promise<void>
  }
  tools: {
    /** Every registered tool with the state the user's toggles give it. */
    list: () => Promise<ToolInfo[]>
    /** Saves the API key of one search provider; an empty key removes it. */
    saveSearchKey: (provider: WebSearchProviderId, apiKey: string) => Promise<void>
    /** The same for the service web_fetch reads pages with. */
    saveFetchKey: (provider: WebFetchProviderId, apiKey: string) => Promise<void>
  }
  ui: {
    /** Asks the page what its agent bridge can see, on behalf of the `pilot_ui` tool. */
    onCall: (callback: (call: AgentUiCall) => void) => () => void
    reply: (reply: AgentUiReply) => void
  }
  mcp: {
    /** Every configured server with its live connection state. */
    get: () => Promise<McpState>
    /** Saves a server and (re)connects it. `previousId` renames instead of adding a second entry. */
    save: (draft: McpServerDraft) => Promise<McpState>
    delete: (id: string) => Promise<McpState>
    /** Stops the server process and starts it again from the saved configuration. */
    restart: (id: string) => Promise<McpState>
    /** Opens the browser and completes the OAuth flow; resolves once the server is connected. */
    authorize: (id: string) => Promise<McpState>
    onChange: (callback: (state: McpState) => void) => () => void
  }
  hooks: {
    /** All configured hooks from every layer, with trust state and recent run records. */
    get: () => Promise<FileState<HookState>>
    /** Writes the user-level hooks.json; project and local files stay read-only here. */
    save: (config: HookConfig) => Promise<FileState<HookState>>
    delete: (id: string) => Promise<FileState<HookState>>
    onChange: (callback: (state: FileState<HookState>) => void) => () => void
    onRecord: (callback: (records: HookRunRecord[]) => void) => () => void
    onNotice: (callback: (notice: HookNotice) => void) => () => void
    runs: () => Promise<HookRunRecord[]>
    clearRecords: () => Promise<FileState<HookState>>
    trust: (root: string) => Promise<FileState<HookState>>
    untrust: (root: string) => Promise<FileState<HookState>>
    /** Runs one already-saved handler against a sample input; never accepts a command from the renderer. */
    test: (id: string, sample: HookInput) => Promise<HookRunRecord>
    /** Lets a hook validate or inject context before a slash command expands. */
    expandPrompt: (text: string) => Promise<{ text: string; blockReason?: string }>
  }
  instructions: {
    /** Opens the native picker. Empty when the user cancels; paths come back canonical. */
    pick: () => Promise<string[]>
    /** Size, token estimate and availability of the listed files, in the order they were asked for. */
    inspect: (paths: string[]) => Promise<InstructionFileInfo[]>
    /**
     * Each listed workspace's own chain, weakest first: the files a conversation there picks up
     * without them being added. A workspace that discovers nothing is left out of the result.
     */
    discovered: (workspaces: SettingsWorkspace[]) => Promise<InstructionChain[]>
    /** Shows the file selected in the OS file manager. */
    reveal: (path: string) => Promise<void>
  }
  skills: {
    /** Opens the native picker for skill folders and files. Empty when the user cancels. */
    pick: () => Promise<string[]>
    /** The skills each imported source holds, or why it holds none, in the order asked for. */
    inspect: (paths: string[]) => Promise<SkillSourceInfo[]>
    /**
     * Every skill the listed workspaces offer: the ones every workspace sees first (`workspace:
     * null`), then each workspace's own `.agents/skills`, tagged with the workspace it came from.
     */
    list: (workspaces: SettingsWorkspace[]) => Promise<SkillRow[]>
    /**
     * Writes the skill's `disable-model-invocation` frontmatter: `false` lets the model find it,
     * `true` keeps it for `/name` only. Every other line of the file is left as it was.
     */
    discoverable: (path: string, discoverable: boolean) => Promise<void>
    /** Shows a source selected in the OS file manager. */
    reveal: (path: string) => Promise<void>
    /**
     * Resolves a source through `skills` and answers with the skills it offers, without writing
     * anything. A source holding several is a list to choose from, not an error.
     */
    preview: (source: string) => Promise<RemoteSkillCatalog>
    /** Installs the chosen skills into `~/.agents/skills` or one workspace's `.agents/skills`. */
    install: (request: SkillInstallRequest) => Promise<void>
  }
  commands: {
    /** Every `/` command the workspace chain offers, imported sources included. */
    list: (roots: string[]) => Promise<CommandTemplate[]>
    /**
     * The settings page's list: every command the listed workspaces offer, the ones all of them get
     * first (`workspace: null`), then what each workspace adds or overrides.
     */
    all: (workspaces: SettingsWorkspace[]) => Promise<CommandRow[]>
    /** Opens the native picker for template folders and files. Empty when the user cancels. */
    pick: () => Promise<string[]>
    /** The commands each imported source holds, or why it holds none, in the order asked for. */
    inspect: (paths: string[]) => Promise<CommandSourceInfo[]>
    /** Shows a template file selected in the OS file manager. */
    reveal: (path: string) => Promise<void>
  }
  files: {
    /** Files to mention with `@`, best match first; an empty query lists what the roots hold. */
    search: (roots: WorkspaceRoot[], query: string) => Promise<MentionFile[]>
    /**
     * Dropped paths in the spelling a mention uses — absolute, with `/` separators — in the order
     * given. One that is gone is left out.
     */
    mention: (paths: string[]) => Promise<string[]>
    /** The head of a file for the preview panel; the result says why it cannot be shown. */
    read: (path: string) => Promise<FilePreviewResult>
    /** Opens the native picker for one file. Empty when the user cancels. */
    pick: () => Promise<string>
    /** Opens it for several, for the composer to mention. Empty when the user cancels. */
    pickMany: () => Promise<string[]>
  }
  git: {
    /** Every changed file of the container's roots, grouped per root, as HEAD sees the worktree. */
    changes: (containerId: string) => Promise<GitWorkspaceChanges>
    /** One file's two versions, read when the panel opens it rather than with the list. */
    file: (project: string, change: GitFileRequest) => Promise<GitFileText>
    /** The worktree against the index: exactly what discarding unstaged changes would drop. */
    unstaged: (containerId: string) => Promise<GitUnstaged>
    /**
     * Reverts every unstaged change in the container's roots (`git restore --worktree`). Staged
     * changes and untracked files are left alone; nothing outside those roots is touched.
     */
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
    onChange: (callback: (state: ModelProvidersState) => void) => () => void
  }
  chat: {
    list: () => Promise<ChatSessionSummary[]>
    containers: () => Promise<ChatContainer[]>
    /** Opens the native picker. Null when the user cancels; an already-open path reuses its container. */
    addContainer: (kind: 'folder' | 'workspace') => Promise<ChatContainer | null>
    /**
     * Adds the container the path names — a folder or a `.code-workspace` file — the way the picker
     * would. Null when it names neither.
     */
    addContainerPath: (path: string) => Promise<ChatContainer | null>
    /** Removes the container only: its conversations move to the built-in one. */
    removeContainer: (id: string) => Promise<void>
    /** Renames the container in place. The built-in default one keeps its localized name. */
    renameContainer: (id: string, name: string) => Promise<ChatContainer>
    catalog: () => Promise<ChatModelCatalog>
    get: (id: string) => Promise<ChatSessionState | null>
    /**
     * One image of a stored message. The state carries an image part without its bytes, so this is
     * what fills a bubble the first time the picture is drawn.
     */
    image: (messageId: string, partId: string) => Promise<ChatImage | null>
    /** Writes one picture to a file the user picks; false when it was cancelled or the row is gone. */
    saveImage: (messageId: string, partId: string) => Promise<boolean>
    /** Puts one picture on the clipboard. */
    copyImage: (messageId: string, partId: string) => Promise<boolean>
    /** Clears the conversation's unread mark, which is what the sidebar's dot shows. */
    markRead: (id: string) => Promise<void>
    /**
     * Reports the conversation a window has on screen, or null when it shows none. Only decides
     * whether a reply that finishes while it is on screen still counts as unread.
     */
    setActive: (id: string | null) => void
    /** The draft conversation or unsent text stored under `id`, or undefined when there is neither. */
    draft: (id: string) => Promise<ChatDraft | undefined>
    /** The box as it stands, as mention HTML: the draft itself, chips and text together. */
    saveDraft: (id: string, html: string, containerId: string) => Promise<void>
    /** The pictures of an unsent prompt, kept as files beside the draft rather than in its row. */
    draftImages: (id: string) => Promise<ChatDraftImage[]>
    /** The whole set as the box holds it: files already stored are left alone, the rest are deleted. */
    saveDraftImages: (id: string, images: readonly ChatDraftImage[]) => Promise<void>
    /** Turns the draft into a conversation and starts its first run, atomically. */
    start: (
      id: string,
      containerId: string,
      model: ChatModelRef,
      effort: ChatEffortLevel,
      /** Empty when the prompt is only images. */
      text: string,
      images: readonly ChatImage[],
      /** The prompt as the box showed it, when a `/` command expanded into something else. */
      display?: string,
    ) => Promise<ChatSessionState>
    /**
     * Starts a run and replies with the state it started from, whose `partial` is still empty. The
     * reply can arrive after the first `delta`, so callers merge it rather than treat it as newer.
     */
    send: (
      id: string,
      text: string,
      images: readonly ChatImage[],
      display?: string,
    ) => Promise<ChatSessionState>
    /** Cuts the last reply and runs the prompt before it again. */
    regenerate: (id: string) => Promise<ChatSessionState>
    /** Appends to the last reply instead of writing a new one. */
    continueReply: (id: string) => Promise<ChatSessionState>
    /** Moves a reply to the archived answer before (-1) or after (1) it. */
    switchVariant: (id: string, messageId: string, direction: -1 | 1) => Promise<ChatSessionState>
    /** Saves a conversation as JSON; null when the save dialog was closed. */
    exportChat: (id: string) => Promise<string | null>
    /** Reads a conversation from JSON into a new session; null when the dialog was closed. */
    importChat: (fallbackTitle: string) => Promise<string | null>
    /** Replaces a prompt with new text, cuts everything after it, and runs it again. */
    editResend: (
      id: string,
      messageId: string,
      text: string,
      images: readonly ChatImage[],
      display?: string,
    ) => Promise<ChatSessionState>
    /**
     * Rewinds to a prompt: the conversation from it onwards, the files the turns after it changed, or
     * both. Files are restored before the messages are cut.
     */
    rollback: (
      id: string,
      messageId: string,
      restore: ChatRollbackRestore,
    ) => Promise<ChatRollbackOutcome>
    /** What that rollback would do, for the confirmation dialog; null when the prompt is gone. */
    rollbackPreview: (id: string, messageId: string) => Promise<ChatRollbackPreview | null>
    /**
     * The file as the turn that answered prompt `seq` found it. `before` is null for a file the turn
     * created; the whole result is null when retention has dropped the snapshot, and `changedLater`
     * says the file has moved on since, so the panel can label the diff honestly. `base: 'head'` asks
     * for HEAD instead, which is the turn's starting point for a file git saw change while clean.
     */
    turnBefore: (
      id: string,
      seq: number,
      path: string,
      base?: 'head',
    ) => Promise<TurnFileBefore | null>
    /**
     * Stops the run in flight; `false` when no run took the stop. `afterThinking` lets the thought
     * being written finish first, so a reply cut for a new message keeps a replayable thinking block.
     */
    abort: (id: string, mode?: ChatAbortMode) => Promise<boolean>
    /**
     * Replaces the oldest part of the conversation with a summary, leaving every stored message in
     * place. Everything but `compacted` says which condition stopped it — nothing to fold, not worth
     * the summary, or the user's stop — so the window can explain it; a real failure rejects.
     */
    compact: (id: string) => Promise<ChatCompactionOutcome>
    /**
     * Hands the user's answers to the `askUser` call that is waiting for them. A question that is no
     * longer pending (the run was stopped) is answered with false.
     */
    answerQuestion: (requestId: string, answers: ChatAnswers) => Promise<boolean>
    /**
     * Lets a run that reached its tool budget go on, or stops it. False when the pause is gone: it
     * was answered already, or the run was stopped while the prompt was still on screen.
     */
    answerLimit: (requestId: string, decision: ChatLimitDecision) => Promise<boolean>
    /**
     * Allows or refuses the tool call the run is holding. `remember` stores an always-allow rule
     * for the call's scope. False when the ask is gone: it was answered already, or the run stopped.
     */
    answerApproval: (
      requestId: string,
      decision: ChatApprovalDecision,
      remember: boolean,
    ) => Promise<boolean>
    setModel: (id: string, model: ChatModelRef) => Promise<ChatSessionState>
    /** How hard the model thinks on the next request; `off` never asks, `default` sends no level. */
    setEffort: (id: string, effort: ChatEffortLevel) => Promise<ChatSessionState>
    /** Drops the frozen prompt and tool list; the next run rebuilds both from current settings. */
    refreshContext: (id: string) => Promise<void>
    /** Sets the conversation's title, replacing the one derived from its first message. */
    renameSession: (id: string, title: string) => Promise<void>
    /** Hides a conversation without deleting it; its messages stay stored. */
    archive: (id: string) => Promise<void>
    unarchive: (id: string) => Promise<void>
    /**
     * Copies a conversation into a new one — whole, or up to a message when `untilSeq` is given
     * (a fork). Returns the new conversation's id.
     */
    duplicate: (id: string, untilSeq?: number) => Promise<{ id: string }>
    /** Deletes a conversation and its messages for good. The renderer only offers this once archived. */
    deleteChat: (id: string) => Promise<void>
    onEvent: (callback: (event: ChatEvent) => void) => () => void
  }
}
