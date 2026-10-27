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
} from '../chat/chat.js'
import type { CredentialInfo, ProtectorAvailability } from '../credentials/credentials.js'
import type { ModelProvidersState, ProviderDraft } from '../providers/model-provider-schema.js'
import type { InstructionFileInfo } from '../settings/instructions.js'
import type { FileState, Settings, SettingsPatch } from '../settings/settings-schema.js'
import type { ToolInfo } from '../tools/tool-catalog.js'

/** Colours painted outside the renderer: the caption strip glyphs and the window background. */
export type ChromeColors = { backgroundColor: string; symbolColor: string }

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
  /** The real path of a dropped file: the only thing a drop hands the page is a `File`. */
  getPathForFile: (file: File) => string
  cli: {
    status: () => Promise<boolean>
    install: () => Promise<void>
    uninstall: () => Promise<void>
  }
  settings: {
    get: () => Promise<FileState<Settings>>
    update: (patch: SettingsPatch) => Promise<void>
    onChange: (callback: (state: FileState<Settings>) => void) => () => void
  }
  tools: {
    /** Every registered tool with the state the user's toggles give it. */
    list: () => Promise<ToolInfo[]>
  }
  instructions: {
    /** Opens the native picker. Empty when the user cancels; paths come back canonical. */
    pick: () => Promise<string[]>
    /** Size, token estimate and availability of the listed files, in the order they were asked for. */
    inspect: (paths: string[]) => Promise<InstructionFileInfo[]>
    /** Shows the file selected in the OS file manager. */
    reveal: (path: string) => Promise<void>
  }
  credentials: {
    status: () => Promise<CredentialStatus>
  }
  models: {
    get: () => Promise<ModelProvidersState>
    save: (draft: ProviderDraft) => Promise<ModelProvidersState>
    setDisabled: (id: string, disabled: boolean) => Promise<ModelProvidersState>
    test: (id: string) => Promise<void>
    delete: (id: string) => Promise<ModelProvidersState>
    onChange: (callback: (state: ModelProvidersState) => void) => () => void
  }
  clipboard: {
    /** Writes text to the system clipboard; a run's reply is copied from here, not from the
     * renderer, where `navigator.clipboard` can silently fail in a packaged build. */
    writeText: (text: string) => Promise<void>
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
    /** Clears the conversation's unread mark, which is what the sidebar's dot shows. */
    markRead: (id: string) => Promise<void>
    /**
     * Reports the conversation a window has on screen, or null when it shows none. Only decides
     * whether a reply that finishes while it is on screen still counts as unread.
     */
    setActive: (id: string | null) => void
    /** The draft conversation or unsent text stored under `id`, or undefined when there is neither. */
    draft: (id: string) => Promise<ChatDraft | undefined>
    saveDraftText: (id: string, text: string) => Promise<void>
    /** Turns the draft into a conversation and starts its first run, atomically. */
    start: (
      id: string,
      containerId: string,
      model: ChatModelRef,
      effort: ChatThinkingLevel,
      text: string,
    ) => Promise<ChatSessionState>
    /**
     * Starts a run and replies with the state it started from, whose `partial` is still empty. The
     * reply can arrive after the first `delta`, so callers merge it rather than treat it as newer.
     */
    send: (id: string, text: string) => Promise<ChatSessionState>
    /** Cuts the last reply and runs the prompt before it again. */
    regenerate: (id: string) => Promise<ChatSessionState>
    /** Replaces a prompt with new text, cuts everything after it, and runs it again. */
    editResend: (id: string, messageId: string, text: string) => Promise<ChatSessionState>
    abort: (id: string) => Promise<boolean>
    /**
     * Replaces the oldest part of the conversation with a summary, leaving every stored message in
     * place. `noop` means nothing was worth compacting; a real failure rejects.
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
    setModel: (id: string, model: ChatModelRef) => Promise<ChatSessionState>
    /** How hard the model thinks on the next request; `off` never asks. */
    setEffort: (id: string, effort: ChatThinkingLevel) => Promise<ChatSessionState>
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
