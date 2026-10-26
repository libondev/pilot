import type {
  ChatAnswers,
  ChatContainer,
  ChatDraft,
  ChatEvent,
  ChatModelRef,
  ChatSessionState,
  ChatSessionSummary,
  ChatThinkingLevel,
  ModelCatalog,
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
    set: (credentialId: string, apiKey: string) => Promise<CredentialInfo>
    delete: (credentialId: string) => Promise<boolean>
  }
  models: {
    get: () => Promise<ModelProvidersState>
    save: (draft: ProviderDraft) => Promise<ModelProvidersState>
    /** Switches one provider off (or back on) without writing the rest of its configuration again. */
    setDisabled: (id: string, disabled: boolean) => Promise<ModelProvidersState>
    delete: (id: string) => Promise<ModelProvidersState>
    onChange: (callback: (state: ModelProvidersState) => void) => () => void
  }
  chat: {
    list: () => Promise<ChatSessionSummary[]>
    containers: () => Promise<ChatContainer[]>
    /** Opens the native picker. Null when the user cancels; an already-open path reuses its container. */
    addContainer: (kind: 'folder' | 'workspace') => Promise<ChatContainer | null>
    /** Removes the container only: its conversations move to the built-in one. */
    removeContainer: (id: string) => Promise<void>
    /** Renames the container in place. The built-in default one keeps its localized name. */
    renameContainer: (id: string, name: string) => Promise<ChatContainer>
    catalog: () => Promise<ModelCatalog>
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
    /** Creates the draft conversation, or records a different model for one that already exists. */
    saveDraftModel: (id: string, containerId: string, model: ChatModelRef) => Promise<void>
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
    abort: (id: string) => Promise<boolean>
    /**
     * Hands the user's answers to the `askUser` call that is waiting for them. A question that is no
     * longer pending (the run was stopped) is answered with false.
     */
    answerQuestion: (requestId: string, answers: ChatAnswers) => Promise<boolean>
    setModel: (id: string, model: ChatModelRef) => Promise<ChatSessionState>
    /** How hard the model thinks on the next request; `off` never asks. */
    setEffort: (id: string, effort: ChatThinkingLevel) => Promise<ChatSessionState>
    /** Sets the conversation's title, replacing the one derived from its first message. */
    renameSession: (id: string, title: string) => Promise<void>
    /** Hides a conversation without deleting it; its messages stay stored. */
    archive: (id: string) => Promise<void>
    unarchive: (id: string) => Promise<void>
    /** Deletes a conversation and its messages for good. The renderer only offers this once archived. */
    deleteChat: (id: string) => Promise<void>
    onEvent: (callback: (event: ChatEvent) => void) => () => void
  }
}
