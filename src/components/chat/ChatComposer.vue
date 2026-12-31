<script setup lang="ts">
import type { AgentRow } from '../../../shared/agents/profile.js'
import type {
  ChatAgentRef,
  ChatModelRef,
  ChatSessionRef,
  ChatSubagentSummary,
} from '../../../shared/chat/chat.js'
import type { MentionFile } from '../../../shared/chat/file-mention.js'
import type { CommandTemplate } from '../../../shared/commands/commands.js'
import type { SkillRow } from '../../../shared/settings/skills.js'
import type { SettingsWorkspace } from '../../../shared/settings/workspaces.js'
import type { WorkspaceLocation } from '../../../shared/workspace/connections.js'
import type { ActionContext, ActionMessage, AppAction } from '../../actions/types.js'
import type { ClipboardImages } from '../../composables/chat/attachments.js'
import type { ChatAttachment } from '../../composables/chat/session.js'
import type { ListOption, ListOptions } from 'pxd'
import type { Component } from 'vue'
import PImagePreview from 'pxd/components/image-preview'
import PMention from 'pxd/components/mention'
import { isNil } from 'pxd/utils/is'
import { mentionHtmlToText } from 'pxd/utils/mention-html'
import { computed, defineAsyncComponent, nextTick, shallowRef, watch } from 'vue'
import ITablerBolt from '~icons/tabler/bolt'
import ITablerBook from '~icons/tabler/book'
import ITablerBotId from '~icons/tabler/bot-id'
import ITablerCornerDownLeft from '~icons/tabler/corner-down-left'
import ITablerFile from '~icons/tabler/file'
import ITablerFolder from '~icons/tabler/folder'
import ITablerHourglass from '~icons/tabler/hourglass'
import ITablerMessageCircle from '~icons/tabler/message-circle'
import ITablerPlayerStopFilled from '~icons/tabler/player-stop-filled'
import ITablerPlus from '~icons/tabler/plus'
import ITablerRobot from '~icons/tabler/robot'
import ITablerSend from '~icons/tabler/send'
import ITablerTerminal2 from '~icons/tabler/terminal-2'
import ITablerTool from '~icons/tabler/tool'
import ITablerUsersGroup from '~icons/tabler/users-group'
import ITablerWorld from '~icons/tabler/world'
import {
  chatImageBytesOf,
  chatImageExtensionOf,
  defaultChatContainerId,
  maxChatAgentRefs,
  maxChatImages,
  maxChatImagesTotalBytes,
  maxChatSessionRefs,
  sameModel,
} from '../../../shared/chat/chat.js'
import { fuzzyMatch } from '../../../shared/chat/fuzzy.js'
import { appActions } from '../../actions/index.js'
import { useAgentCopy } from '../../composables/agents/use-agent-copy.js'
import { useAgents } from '../../composables/agents/use-agents.js'
import { attachmentSrc, clipboardImages, readImages } from '../../composables/chat/attachments.js'
import { isActionEnabled, isBuiltinEnabled } from '../../composables/chat/builtin-toggles.js'
import { modelVisionOf } from '../../composables/chat/catalog.js'
import { expandComposerText, composerActionOf } from '../../composables/chat/commands.js'
import { createScopedList } from '../../composables/chat/scoped-list.js'
import {
  extractAgentRefs,
  extractSessionRefs,
  inspectMentionHtml,
  searchMentionAgents,
  searchMentionSessions,
} from '../../composables/chat/session-mentions.js'
import {
  chatContainers,
  containerById,
  containerRootsOf,
  sessions,
} from '../../composables/chat/state.js'
import { useContainerName } from '../../composables/layout/use-sidebar-tree.js'
import {
  isBuiltinAgentEnabled,
  isBuiltinSquadEnabled,
} from '../../composables/settings/builtin-resource-toggles.js'
import { useSquads } from '../../composables/squads/use-squads.js'
import { appSettings, setSetting } from '../../composables/use-app-settings.js'
import { whenIdle } from '../../composables/when-idle.js'
import { useChatSessionContext } from '../../contexts/chat-session.js'
import { usePanesContext } from '../../contexts/panes.js'
import { errorText } from '../../i18n/errors.js'
import { hasModKey, modKey } from '../../i18n/shortcut.js'
import { withApi } from '../../ipc/action.js'
import { electronApi as api } from '../../ipc/electron-api.js'
import { lookupModelMeta } from '../../settings/model-limits.js'
import ChatAgentSelect from './ChatAgentSelect.vue'
import ChatApprovalSelect from './ChatApprovalSelect.vue'
import ChatConnectionStatus from './ChatConnectionStatus.vue'
import ChatContextUsage from './ChatContextUsage.vue'
import ChatModelSelect from './ChatModelSelect.vue'
import ChatWorkspaceSelect from './ChatWorkspaceSelect.vue'
import { filterCommandGroups } from './composer-completion.js'

const ChatModelSwitchDialog = defineAsyncComponent(() => import('./ChatModelSwitchDialog.vue'))

/** Sending is emitted, not navigated: the URL already names the conversation. */
const emit = defineEmits<{
  send: [
    text: string,
    html: string,
    immediate: boolean,
    sessionRefs: ChatSessionRef[],
    agentRefs: ChatAgentRef[],
  ]
  cancelEdit: []
}>()

const { t, te } = useI18n()

const props = defineProps<{
  variant?: 'subagent'
  subagents?: readonly ChatSubagentSummary[]
}>()

/** A subagent's composer talks to one child run: no model, approval, workspace or app actions of its own. */
const embedded = computed(() => props.variant === 'subagent')
const containerName = useContainerName()

const chat = useChatSessionContext()
const { browser, panel } = usePanesContext()
const {
  chat: activeChat,
  draft: chatDraft,
  streaming: chatStreaming,
  stopping: chatStopping,
  waitingForThought: chatWaitingForThought,
  compacting: chatCompacting,
  composer: chatComposer,
  composerHtml: sessionHtml,
  attachments: chatAttachments,
  editing: composerEditing,
} = chat

const currentModel = computed(() => activeChat.value?.session.model)
const subagents = computed(() => props.subagents ?? [])
const subagentActiveCount = computed(
  () => subagents.value.filter((item) => item.running || item.waiting).length,
)

// The conversation's own tabs run unseen in the background until the panel shows them
const hasConversationBrowser = computed(() => browser.state.value.tabs.some((tab) => tab.shared))

const showConversationBrowser = () => {
  void browser.show()
}

const showSubagentsButton = computed(
  () =>
    !embedded.value &&
    !chatDraft.value &&
    (Boolean(activeChat.value?.session.squadId) || subagents.value.length > 0),
)

const subagentLabel = computed(() => activeChat.value?.session.subagentName ?? '')

const openSubagents = () => {
  const current = activeChat.value

  if (current) {
    const waitingChild = subagents.value.find((item) => item.waiting)

    panel.open({
      kind: 'subagents',
      sessionId: current.session.id,
      shared: true,
      title: current.session.squadId ? t('rightPanel.squad.title') : undefined,
      ...(waitingChild ? { childId: waitingChild.id } : {}),
    })
  }
}

const pendingModel = shallowRef<ChatModelRef | null>(null)

// Switching a conversation with history starts a new cache prefix: warn before paying for it.
const onModelChange = (value: ChatModelRef) => {
  const current = activeChat.value

  if (!current || !value || current.streaming) {
    return
  }

  if (current.session.model && sameModel(current.session.model, value)) {
    return
  }

  if (!appSettings.value.modelSwitchWarning) {
    void chat.setModel(value)
    return
  }

  if (!current.session.history.entries.length) {
    void chat.setModel(value)
    return
  }

  pendingModel.value = value
}

const confirmModelSwitch = (dontAsk: boolean) => {
  const target = pendingModel.value
  pendingModel.value = null

  if (dontAsk) {
    void setSetting('modelSwitchWarning', false)
  }

  if (target) {
    void chat.setModel(target)
  }
}

// Advisory only, and looked up lazily so the catalog stays unparsed until an image is attached.
const modelSeesImages = shallowRef<boolean | undefined>(undefined)
let visionLookup = 0

watch(
  () => [currentModel.value, chatAttachments.value.length > 0] as const,
  async ([model, attached]) => {
    const lookup = ++visionLookup

    if (!model || !attached) {
      modelSeesImages.value = undefined

      return
    }

    const savedVision = modelVisionOf(model)

    if (savedVision !== undefined) {
      modelSeesImages.value = savedVision
      return
    }

    const input = (
      await lookupModelMeta(model.modelId, { providerId: model.providerId }).catch(() => undefined)
    )?.modalities?.input
    const vision = input?.length ? input.includes('image') : undefined

    // The model may have been switched again while the catalog was still parsing
    if (lookup === visionLookup) {
      modelSeesImages.value = vision
    }
  },
  { immediate: true },
)

// The box holds mention HTML so a `/` command can be a chip; everything downstream keeps plain text.
const composerHtml = sessionHtml

const MAX_HISTORY = 50

// The box's markup, chips included: recalling the stored message would put the expanded prompt back.
const sentHistory = shallowRef<string[]>([])

// 0 is the live draft, n is n steps back into the history
let historyStep = 0
let draftBeforeRecall = ''

const composerEl = shallowRef<HTMLElement>()
const editorSelector = '[contenteditable="true"]'

const editorOf = () => composerEl.value?.querySelector<HTMLElement>(editorSelector) ?? null

const onInput = (html: string) => {
  chat.setComposer(mentionHtmlToText(html), html)
  historyStep = 0
  commandNotice.value = null
}

watch(
  () => activeChat.value?.session.id,
  () => {
    sentHistory.value = []
    historyStep = 0
    draftBeforeRecall = ''
    activeAction.value = null
  },
)

watch(composerEditing, () => {
  historyStep = 0
})

const remember = (html: string) => {
  if (!html.trim() || sentHistory.value[sentHistory.value.length - 1] === html) {
    return
  }

  sentHistory.value = [...sentHistory.value, html].slice(-MAX_HISTORY)
}

/** Empty only at the edge of the text, which is how recall tells a caret from a boundary. */
const caretSpanTo = (editor: HTMLElement, edge: 'start' | 'end') => {
  const selection = window.getSelection()
  const caret = selection?.rangeCount ? selection.getRangeAt(0) : null

  if (!caret || !editor.contains(caret.startContainer)) {
    return undefined
  }

  const range = document.createRange()
  range.selectNodeContents(editor)

  if (edge === 'start') {
    range.setEnd(caret.startContainer, caret.startOffset)
  } else {
    range.setStart(caret.startContainer, caret.startOffset)
  }

  return range.toString()
}

const placeCaretAtEnd = (editor: HTMLElement) => {
  const range = document.createRange()
  range.selectNodeContents(editor)
  range.collapse(false)

  const selection = window.getSelection()
  selection?.removeAllRanges()
  selection?.addRange(range)
  editor.focus({ preventScroll: true })
}

const focus = () => {
  void nextTick(() => {
    const editor = editorOf()

    if (editor) {
      placeCaretAtEnd(editor)
    }
  })
}

watch(chat.composerFocus, () => focus())

const writeComposer = (html: string) => {
  chat.setComposer(mentionHtmlToText(html), html)

  // pxd swaps the editor's content when the model value changes and leaves the caret where it was
  void nextTick(() => {
    const editor = editorOf()

    if (editor) {
      placeCaretAtEnd(editor)
    }
  })
}

/** Handles an arrow key the history claims; false leaves the key to the editor. */
const recallKey = (event: KeyboardEvent) => {
  const editor = event.currentTarget as HTMLElement | null

  if (!editor) {
    return false
  }

  if (event.key === 'ArrowUp') {
    if (historyStep === 0 && caretSpanTo(editor, 'start') !== '') {
      return false
    }

    if (!sentHistory.value.length) {
      return false
    }

    event.preventDefault()

    if (historyStep >= sentHistory.value.length) {
      return true
    }

    if (historyStep === 0) {
      draftBeforeRecall = composerHtml.value
    }

    historyStep += 1
    writeComposer(sentHistory.value[sentHistory.value.length - historyStep] ?? '')

    return true
  }

  if (historyStep === 0 || caretSpanTo(editor, 'end') !== '') {
    return false
  }

  event.preventDefault()
  historyStep -= 1
  writeComposer(
    historyStep === 0
      ? draftBeforeRecall
      : (sentHistory.value[sentHistory.value.length - historyStep] ?? ''),
  )

  return true
}

// PMention's @submit carries only the HTML; track whether Enter came with the primary modifier.
let submitImmediate = false

// A key another handler already claimed belongs to it
const onEditorKeydown = (event: KeyboardEvent) => {
  if (event.defaultPrevented) {
    return
  }

  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
    submitImmediate = hasModKey(event)

    return
  }

  if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
    // A modified or composing arrow selects text, or belongs to the IME
    const plain = !event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey

    if (plain && !event.isComposing && !composerEditing.value) {
      recallKey(event)
    }

    return
  }
}

/** An Esc the suggest popover did not claim cancels editing a queued message. */
const onComposerKeydown = (event: KeyboardEvent) => {
  if (event.key !== 'Escape' || event.isComposing || event.defaultPrevented) {
    return
  }

  const editor = editorOf()

  if (!editor || !(event.target instanceof Node) || !editor.contains(event.target)) {
    return
  }

  if (composerEditing.value) {
    event.preventDefault()
    emit('cancelEdit')
  }
}

const { rows: chatCommands, read: loadChatCommands } = createScopedList<
  CommandTemplate,
  readonly WorkspaceLocation[]
>((roots) => api?.commands.list(roots) ?? Promise.resolve([]))
const { rows: chatSkills, read: loadChatSkills } = createScopedList<
  SkillRow,
  readonly WorkspaceLocation[]
>(
  (roots) =>
    api?.skills.list([
      { id: '', name: '', roots: roots.map((root) => root.path), locations: [...roots] },
    ]) ?? Promise.resolve([]),
)

const containerRoots = computed(() => containerRootsOf(activeChat.value?.session.containerId))

const mentionWorkspaces = computed<SettingsWorkspace[]>(() => {
  const session = activeChat.value?.session

  if (!session || embedded.value) {
    return []
  }

  const container = containerById.value.get(session.containerId)
  const roots = containerRoots.value

  return container && roots.length
    ? [
        {
          id: container.id,
          name: container.name,
          roots: roots.map((root) => root.path),
          locations: roots.map((root) => ({
            connectionId: root.connectionId,
            path: root.path,
          })),
        },
      ]
    : []
})

const mentionAgentsReady = computed(() => {
  const session = activeChat.value?.session

  if (!session || embedded.value) {
    return false
  }

  return session.containerId === defaultChatContainerId || chatContainers.value.length > 0
})

const mentionAgentsRequested = shallowRef(false)
const mentionAgentsEnabled = computed(
  () => mentionAgentsReady.value && (chatDraft.value || mentionAgentsRequested.value),
)

const {
  rows: agentRows,
  loading: agentsLoading,
  whenReady: agentsReady,
} = useAgents(mentionWorkspaces, mentionAgentsEnabled)
const {
  rows: squadRows,
  loading: squadsLoading,
  whenReady: squadsReady,
} = useSquads(mentionWorkspaces, mentionAgentsEnabled)

watch(
  [mentionAgentsReady, chatDraft],
  ([ready, isDraft]) => {
    if (!ready || mentionAgentsRequested.value) {
      return
    }

    if (isDraft) {
      mentionAgentsRequested.value = true
      return
    }

    whenIdle(() => {
      if (mentionAgentsReady.value && !chatDraft.value) {
        mentionAgentsRequested.value = true
      }
    })
  },
  { immediate: true },
)

const currentSquad = computed(() => {
  const squadId = activeChat.value?.session.squadId

  return squadId
    ? (squadRows.value.find(
        (row) => row.id === squadId && !row.error && isBuiltinSquadEnabled(row),
      ) ?? null)
    : null
})

const currentAgentRow = computed(() => {
  const session = activeChat.value?.session
  const agentId = session?.agentId ?? currentSquad.value?.leaderId ?? null

  return agentId
    ? (agentRows.value.find(
        (row) => row.id === agentId && !row.error && isBuiltinAgentEnabled(row),
      ) ?? null)
    : null
})

const canMentionAgents = computed(() => {
  if (embedded.value) {
    return false
  }

  const row = currentAgentRow.value

  if (activeChat.value?.session.squadId && currentSquad.value) {
    return row?.profile.tools.delegate !== 'off'
  }

  const globalMode = appSettings.value.toolToggles.delegate ?? 'always'

  if (!row) {
    return globalMode !== 'off'
  }

  const agentMode = row.profile.tools.delegate

  if (agentMode === undefined) {
    return false
  }

  const effective = agentMode === 'inherit' ? globalMode : agentMode

  return effective !== 'off'
})

const rootLocations = computed(() =>
  containerRoots.value.map((root) => ({ connectionId: root.connectionId, path: root.path })),
)

const commandsReadyKey = computed(() => {
  const session = activeChat.value?.session

  if (!session) {
    return null
  }

  if (session.containerId !== defaultChatContainerId && !chatContainers.value.length) {
    return null
  }

  return rootLocations.value.map((root) => `${root.connectionId}\0${root.path}`).join('\n')
})

let loadedCommandsKey: string | null = null
let pendingCommandsLoad: { key: string; promise: Promise<void> } | null = null

const ensureCommandsLoaded = (): Promise<void> => {
  const key = commandsReadyKey.value

  if (key === null) {
    return Promise.resolve()
  }

  if (loadedCommandsKey === key) {
    return Promise.resolve()
  }

  if (pendingCommandsLoad?.key === key) {
    return pendingCommandsLoad.promise
  }

  const roots = rootLocations.value
  const promise = Promise.all([loadChatCommands(roots), loadChatSkills(roots)])
    .then(() => {
      if (commandsReadyKey.value === key) {
        loadedCommandsKey = key
      }
    })
    .finally(() => {
      if (pendingCommandsLoad?.promise === promise) {
        pendingCommandsLoad = null
      }
    })

  pendingCommandsLoad = { key, promise }

  return promise
}

// Wait for session roots and containers before reading commands/skills, and load during idle time
// unless the user opens `/` or submits a command first.
watch(
  commandsReadyKey,
  (key) => {
    if (key === null || key === loadedCommandsKey) {
      return
    }

    whenIdle(() => {
      if (commandsReadyKey.value === key) {
        void ensureCommandsLoaded()
      }
    })
  },
  { immediate: true },
)

const addDroppedPaths = async (paths: readonly string[]) => {
  if (!paths.length) {
    return
  }

  await chat.addMentions(paths)
}

const attachImages = async (files: readonly File[]) => {
  if (!files.length) {
    return
  }

  const { images, dropped } = await readImages(files)

  // The main process refuses an over-total request after the box is cleared, so the box refuses first.
  let room =
    maxChatImagesTotalBytes -
    chatAttachments.value.reduce((sum, image) => sum + chatImageBytesOf(image.data), 0)
  const fitting = images.filter((image) => {
    const bytes = chatImageBytesOf(image.data)

    if (bytes > room) {
      return false
    }

    room -= bytes

    return true
  })

  const { over, duplicates } = chat.addAttachments(fitting)

  attachNotice.value = {
    unreadable: dropped,
    over,
    total: images.length > fitting.length,
    duplicate: duplicates,
  }
}

const emptyAttachNotice = { unreadable: 0, over: 0, total: false, duplicate: 0 }
const attachNotice = shallowRef({ ...emptyAttachNotice })

const attachClipboardImages = async (clipboard: ClipboardImages) => {
  const files = [...clipboard.files]
  let unreadable = clipboard.unreadable

  for (const url of clipboard.urls) {
    const image = await (api?.files.fetchImage(url).catch(() => null) ?? null)

    if (!image) {
      unreadable += 1
      continue
    }

    const binary = atob(image.data)
    const bytes = new Uint8Array(binary.length)

    for (let index = 0; index < binary.length; index += 1) {
      bytes[index] = binary.charCodeAt(index)
    }

    const extension = chatImageExtensionOf[image.mimeType] ?? 'png'

    files.push(new File([bytes], image.name ?? `image.${extension}`, { type: image.mimeType }))
  }

  if (files.length) {
    await attachImages(files)
  }

  if (unreadable) {
    attachNotice.value = {
      ...attachNotice.value,
      unreadable: attachNotice.value.unreadable + unreadable,
    }
  }
}
const hookNotice = shallowRef('')

// An action the composer runs without a model; its dialog, when it has one, is owned by the action.
const activeAction = shallowRef<AppAction | null>(null)
const commandNotice = shallowRef<{ text: string; error?: boolean } | null>(null)
const composerNotice = computed(() => {
  if (chatCompacting.value) {
    return { text: t('chat.context.compacting'), error: false }
  }

  return commandNotice.value
})
const containerId = computed(() => chat.chat.value?.session.containerId ?? '')

const showMessage = (message: ActionMessage | null) => {
  commandNotice.value = message
    ? {
        text: isNil(message.count)
          ? t(message.key, message.named ?? {})
          : t(message.key, message.named ?? {}, message.count),
        error: message.error,
      }
    : null
}

const actionContext: ActionContext = {
  get containerId() {
    return containerId.value
  },
  get hasConversation() {
    const current = activeChat.value

    return !!current && !chat.draft.value && current.session.history.entries.length > 0
  },
  get editing() {
    return composerEditing.value
  },
  get busy() {
    return chatStreaming.value || chatCompacting.value
  },
  clearComposer: () => chat.setComposer('', ''),
  focus,
  notice: showMessage,
  compact: () => chat.compact(),
}

const runAction = async (action: AppAction) => {
  const blocked = action.blockedBy?.(actionContext)

  if (blocked) {
    showMessage(blocked)

    return
  }

  if (action.dialog) {
    activeAction.value = action

    return
  }

  try {
    await action.run?.(actionContext)
  } catch {
    showMessage({ key: 'chat.action.failed', error: true })
  }
}

const activeDialog = computed(() => activeAction.value?.dialog ?? null)

const dismissAttachNotice = () => {
  attachNotice.value = { ...emptyAttachNotice }
}

/** Claims images in the capture phase: the editor's own handler would insert their markup as text. */
const onPaste = (event: ClipboardEvent) => {
  const editor = event.target instanceof Element ? event.target.closest(editorSelector) : null

  if (!editor || !composerEl.value?.contains(editor)) {
    return
  }

  const clipboard = clipboardImages(event.clipboardData)

  if (clipboard.files.length || clipboard.urls.length) {
    event.preventDefault()
    event.stopPropagation()
    void attachClipboardImages(clipboard)
    return
  }

  if (clipboard.unreadable) {
    event.preventDefault()
    event.stopPropagation()
    attachNotice.value = {
      ...emptyAttachNotice,
      unreadable: clipboard.unreadable,
    }
  }
}

/** A shipped command or skill is app copy, so its translated description wins over its own text. */
const descriptionOf = (item: CommandTemplate | SkillRow, kind: 'command' | 'skill') => {
  const key = `chat.builtin.${item.name}`
  const shipped = kind === 'command' || ('readonly' in item && item.readonly)

  return shipped && te(key) ? t(key) : item.description
}

/** Every action name is reserved, even while the action is off, so a command cannot shadow one. */
const actionNames = new Set(appActions.map((action) => action.name))

// A chip keeps only its kind, so one map feeds the suggestion row and the chip's prefix
const mentionIcons: Record<string, Component> = {
  action: ITablerTool,
  builtin: ITablerBolt,
  command: ITablerTerminal2,
  skill: ITablerBook,
  file: ITablerFile,
  folder: ITablerFolder,
  session: ITablerMessageCircle,
  agent: ITablerBotId,
}

/** Chips from before kinds existed carry none, so the trigger picks a stand-in. */
const mentionIconOf = (kind: string | undefined, trigger: string) =>
  (kind ? mentionIcons[kind] : undefined) ??
  (trigger === '/' ? mentionIcons.command : mentionIcons.file)

const availableActions = computed(() =>
  embedded.value ? [] : appActions.filter((action) => isActionEnabled(action.name)),
)

const actionDescription = (action: AppAction) => {
  const key = `chat.action.${action.name}`

  return te(key) ? t(key) : ''
}

const nonActionCommands = computed(() =>
  chatCommands.value.filter((command) => !actionNames.has(command.name)),
)

const builtinOptions = (): ListOption[] =>
  expandableTemplates.value
    .filter((command) => command.source === 'builtin')
    .map((command) => ({
      label: command.name,
      value: command.name,
      description: descriptionOf(command, 'command'),
      icon: mentionIcons.builtin,
      data: { kind: 'builtin' },
    }))

// The switch also covers typing: a built-in turned off is plain text, not a command
const expandableTemplates = computed(() =>
  nonActionCommands.value.filter(
    (template) => template.source !== 'builtin' || isBuiltinEnabled(template.name),
  ),
)

const commandGroups = computed<ListOptions>(() => {
  const actions = availableActions.value.map<ListOption>((action) => ({
    label: action.name,
    value: action.name,
    description: actionDescription(action),
    icon: mentionIcons.action,
    data: { kind: 'action' },
  }))
  const templates = nonActionCommands.value
    .filter((template) => template.source !== 'builtin')
    .map<ListOption>((template) => ({
      label: template.name,
      value: template.name,
      description: template.description,
      icon: mentionIcons.command,
      data: { kind: 'command' },
    }))
  // A template beats a skill of the same name, so the skill is hidden rather than offered twice;
  // a skill another folder already claims is listed once, as the file it resolves to
  const skills = chatSkills.value
    .filter((skill) => !skill.shadowedBy)
    .filter((skill) => !actionNames.has(skill.name))
    .filter((skill) => !chatCommands.value.some((template) => template.name === skill.name))
    .map<ListOption>((skill) => ({
      label: skill.name,
      value: skill.name,
      description: descriptionOf(skill, 'skill'),
      icon: mentionIcons.skill,
      data: { kind: 'skill' },
    }))
  const builtins = builtinOptions()

  return [
    ...(actions.length
      ? [{ type: 'group' as const, label: t('chat.mention.actions'), options: actions }]
      : []),
    ...(builtins.length
      ? [{ type: 'group' as const, label: t('chat.mention.builtin'), options: builtins }]
      : []),
    ...(templates.length
      ? [{ type: 'group' as const, label: t('chat.mention.commands'), options: templates }]
      : []),
    ...(skills.length
      ? [{ type: 'group' as const, label: t('chat.mention.skills'), options: skills }]
      : []),
  ]
})

// `@main.ts#L10-20`: the range suffix is split off before the search and put back on the way in.
const RANGE = /#L\d+(?:-\d+)?$/

const fileOption = (file: MentionFile, range = ''): ListOption => {
  const suffix = file.dir ? '' : range

  return {
    // The chip is spelled with the absolute path the tools resolve as it is
    label: `${file.path}${suffix}`,
    value: `${file.path}${suffix}`,
    display: `${file.display}${suffix}`,
    icon: file.dir ? mentionIcons.folder : mentionIcons.file,
    data: { kind: file.dir ? 'folder' : 'file' },
  }
}

/** The main process index is TTL-bound itself; the same prefix repeats while typing and on each `@` open. */
const FILE_SEARCH_TTL = 5_000
const FILE_SEARCH_LIMIT = 64
const fileSearchCache = new Map<string, { at: number; options: ListOption[] }>()
const fileSearchPending = new Map<string, Promise<ListOption[]>>()

const rootSearchKey = () =>
  containerRoots.value
    .map((root) => [root.id, root.connectionId, root.path, root.name ?? ''].join('\u0000'))
    .join('\u0001')

// The key includes the range so a cached query is already mapped to its `#Lx-y` suffix.
const fileSearchKey = (query: string, range: string) =>
  `${rootSearchKey()}\u0000${range}\u0000${query}`

const rememberFileSearch = (key: string, options: ListOption[]) => {
  fileSearchCache.delete(key)
  fileSearchCache.set(key, { at: Date.now(), options })

  if (fileSearchCache.size > FILE_SEARCH_LIMIT) {
    const oldest = fileSearchCache.keys().next().value

    if (!isNil(oldest)) {
      fileSearchCache.delete(oldest)
    }
  }
}

const searchFiles = (query: string, range = ''): Promise<ListOption[]> => {
  const key = fileSearchKey(query, range)
  const cached = fileSearchCache.get(key)

  if (cached) {
    if (Date.now() - cached.at < FILE_SEARCH_TTL) {
      fileSearchCache.delete(key)
      fileSearchCache.set(key, cached)

      return Promise.resolve(cached.options)
    }

    fileSearchCache.delete(key)
  }

  const pending = fileSearchPending.get(key)

  if (pending) {
    return pending
  }

  const roots = containerRoots.value.map((root) => ({ ...root }))
  const request = (async () => {
    let failed = false
    const rows = await withApi(
      (client) => client.files.search(roots, query),
      [],
      (cause) => {
        failed = true
        api?.log.error('files:search failed', String(cause))
      },
    )
    const options = rows.map((row) => fileOption(row, range))

    if (!failed) {
      rememberFileSearch(key, options)
    }

    return options
  })().finally(() => {
    fileSearchPending.delete(key)
  })

  fileSearchPending.set(key, request)

  return request
}

const sessionOptionsFor = (query: string): ListOption[] =>
  searchMentionSessions({
    sessions: sessions.value,
    containers: containerById.value,
    currentSessionId: activeChat.value?.session.id,
    currentContainerId: activeChat.value?.session.containerId,
    query,
    untitled: t('chat.untitled'),
    archivedLabel: t('chat.archived'),
    containerLabel: containerName,
  }).map((entry) => ({
    label: entry.title,
    value: entry.id,
    display: entry.title,
    ...(entry.description ? { description: entry.description } : {}),
    icon: mentionIcons.session,
    data: { kind: 'session' },
  }))

const { nameOf: agentNameOf, descriptionOf: agentDescriptionOf } = useAgentCopy()

const agentSourceLabel = (row: AgentRow) =>
  row.source === 'workspace'
    ? t('settings.agents.source.workspace', { name: row.workspace?.name ?? '' })
    : t(`settings.agents.source.${row.source}`)

const agentOptionsFor = (query: string): ListOption[] =>
  searchMentionAgents({
    agents: agentRows.value.filter(isBuiltinAgentEnabled),
    squad: activeChat.value?.session.squadId ? currentSquad.value : null,
    currentAgentId: activeChat.value?.session.agentId,
    query,
    sourceLabel: agentSourceLabel,
    nameOf: agentNameOf,
    descriptionOf: agentDescriptionOf,
  }).map((entry) => ({
    label: entry.label,
    value: entry.id,
    display: entry.label,
    ...(entry.description ? { description: entry.description } : {}),
    icon: mentionIcons.agent,
    data: { kind: 'agent' },
  }))

const atOptions = async (query: string, range = ''): Promise<ListOptions> => {
  const fileOptionsPromise = searchFiles(query, range)
  const sessionOptions = range ? [] : sessionOptionsFor(query)

  if (!range && mentionAgentsReady.value) {
    mentionAgentsRequested.value = true
    await Promise.all([agentsReady(), squadsReady()])
  }

  const fileOptions = await fileOptionsPromise
  const agentOptions = !range && canMentionAgents.value ? agentOptionsFor(query) : []
  const groups: ListOptions = []

  if (agentOptions.length) {
    groups.push({ type: 'group', label: t('chat.mention.agents'), options: agentOptions })
  }

  if (sessionOptions.length) {
    groups.push({ type: 'group', label: t('chat.mention.sessions'), options: sessionOptions })
  }

  if (fileOptions.length) {
    groups.push({ type: 'group', label: t('chat.mention.files'), options: fileOptions })
  }

  return groups
}

const composerHint = computed(() => {
  if (embedded.value) {
    return chatStreaming.value
      ? t('rightPanel.subagent.steerPlaceholder')
      : t('rightPanel.subagent.messagePlaceholder')
  }

  return currentModel.value ? t('chat.hint.placeholder') : t('chat.pickModel')
})

const mentionQuery = shallowRef('')

// One popover, two subjects: `/` offers what the user can invoke, `@` what can be pointed at
const optionsFor = (trigger: string): ListOptions | Promise<ListOptions> => {
  mentionQuery.value = ''

  if (trigger === '@') {
    return atOptions('')
  }

  if (commandsReadyKey.value !== null && loadedCommandsKey !== commandsReadyKey.value) {
    return ensureCommandsLoaded().then(() => commandGroups.value)
  }

  return commandGroups.value
}

// Files are searched in the main process, which holds the index; commands answer in the same tick.
const filterOptions = (query: string, trigger: string): ListOptions | Promise<ListOptions> => {
  mentionQuery.value = query

  if (trigger === '@') {
    const range = RANGE.exec(query)?.[0] ?? ''
    const search = range ? query.slice(0, query.length - range.length) : query

    return atOptions(search, range)
  }

  return filterCommandGroups(commandGroups.value, query)
}

const mentionRef = shallowRef<InstanceType<typeof PMention>>()

const pickFiles = async () => {
  const paths = await withApi(
    (client) => client.files.pickMany(),
    [],
    (cause) => api?.log.error('files:pickMany failed', String(cause)),
  )

  await addDroppedPaths(paths)
}

const insertEntries = computed(() => [
  { label: t('chat.insert.files'), value: 'files' },
  { label: t('chat.insert.commands'), value: '/' },
  { label: t('chat.insert.context'), value: '@' },
])

const insertHint = (value: unknown) => (value === '/' || value === '@' ? value : '')

const openInsert = (value: unknown) => {
  if (value === 'files') {
    void pickFiles()

    return
  }

  if (value !== '/' && value !== '@') {
    return
  }

  // The suggest popover that was open is still closing on this tick and refuses to open twice
  setTimeout(() => mentionRef.value?.openSuggest(value))
}

const segmentsOf = (text: string) => {
  const match = mentionQuery.value ? fuzzyMatch(text, mentionQuery.value) : null

  if (!match?.positions.length) {
    return [{ text, hit: false }]
  }

  const hits = new Set(match.positions)
  const segments: { text: string; hit: boolean }[] = []

  // Indexed the same way `fuzzyMatch` reports positions: UTF-16 units, not code points
  for (let index = 0; index < text.length; index += 1) {
    const hit = hits.has(index)
    const last = segments[segments.length - 1]

    if (last && last.hit === hit) {
      last.text += text[index]
    } else {
      segments.push({ text: text[index] ?? '', hit })
    }
  }

  return segments
}

const mentionSummary = computed(() =>
  inspectMentionHtml(composerHtml.value, activeChat.value?.session.id),
)

const sessionRefOver = computed(() => mentionSummary.value.sessionRefCount > maxChatSessionRefs)

const agentRefOver = computed(() => mentionSummary.value.agentRefCount > maxChatAgentRefs)

/** @agent chips alone are not a message: something must be asked of them. */
const textWithoutAgentRefs = (text: string, refs: readonly ChatAgentRef[]) => {
  let rest = text

  for (const ref of refs) {
    rest = rest.split(`@${ref.name}`).join('')
  }

  return rest.trim()
}

const hasContent = computed(() => {
  if (
    textWithoutAgentRefs(chatComposer.value, mentionSummary.value.agentRefs) ||
    chatAttachments.value.length
  ) {
    return true
  }

  return mentionSummary.value.sessionRefCount > 0
})

const sendBtnDisabled = computed(() => {
  if (!currentModel.value || chatCompacting.value) {
    return true
  }

  return !hasContent.value
})

const mainIsStop = computed(
  () => chatCompacting.value || (chatStreaming.value && !hasContent.value),
)

// While a run streams the main button queues; this one steers ahead of the queue: the current step
// finishes and this prompt goes next. A run has to be live and the box has to hold something.
const canSendNow = computed(() => chatStreaming.value && hasContent.value)

const actionIcon = computed(() =>
  chatStreaming.value && hasContent.value ? ITablerHourglass : ITablerSend,
)

const mainButtonTitle = computed(() => {
  if (chatWaitingForThought.value) {
    return t('chat.stoppingThought')
  }

  if (mainIsStop.value) {
    return t('chat.stop')
  }

  if (chatStreaming.value && hasContent.value) {
    return t('chat.queueShortcut', { mod: modKey })
  }

  return t('chat.send')
})

/** Expanding a skill and asking the hooks both await; a second Enter during them sends nothing twice. */
let submitting = false

const submit = async (immediate = false) => {
  if (submitting) {
    return
  }

  hookNotice.value = ''
  commandNotice.value = null

  // The box is read once: the awaits below let the reader type, and this send carries what was there
  const html = composerHtml.value

  if (html.includes('data-mention-trigger="/"')) {
    await ensureCommandsLoaded()
  }

  // An action runs here, with no model: the box only holds the command itself
  const targets = { templates: expandableTemplates.value, skills: chatSkills.value }
  const action = composerActionOf(html, availableActions.value)

  if (action) {
    await runAction(action)

    return
  }

  if (sendBtnDisabled.value) {
    return
  }

  submitting = true

  try {
    // A built-in and a file the user wrote are the same here: a template, expanded as it is sent.
    // A skill is read whole in the main process, so the model gets it in this message.
    const expanded = (await expandComposerText(html, targets)).trim()
    const hook = (await api?.hooks.expandPrompt(expanded)) ?? { text: expanded }

    if (hook.blockReason) {
      hookNotice.value = hook.blockReason
      return
    }

    const text = hook.text.trim()
    const sessionRefs = extractSessionRefs(html, activeChat.value?.session.id)
    const agentRefs = extractAgentRefs(html)

    if (
      !textWithoutAgentRefs(text, agentRefs) &&
      !chatAttachments.value.length &&
      !sessionRefs.length
    ) {
      return
    }

    dismissAttachNotice()

    // Recorded before the session clears the box: a failed send puts the same text back, which
    // `remember` then skips as a duplicate
    remember(html)
    historyStep = 0
    draftBeforeRecall = ''

    // The markup rides along so a failed send can put the chips back rather than their expansion
    emit('send', text, html, immediate, sessionRefs, agentRefs)
  } catch (error) {
    // Nothing left the box: a skill that could not be read names itself and the reader retries
    commandNotice.value = { text: errorText(error), error: true }
  } finally {
    submitting = false
  }
}

const onEditorSubmit = () => {
  const immediate = submitImmediate
  submitImmediate = false
  void submit(immediate)
}

const onMainClick = (event: MouseEvent) => {
  if (mainIsStop.value) {
    void chat.abort()

    return
  }

  void submit(hasModKey(event))
}

const removeAttachment = (image: ChatAttachment) => {
  chat.removeAttachment(image.id)
  dismissAttachNotice()
}

const previewRef = shallowRef<InstanceType<typeof PImagePreview>>()
const previewItems = computed(() =>
  chatAttachments.value.map((image) => ({ src: attachmentSrc(image), alt: image.name })),
)
const openPreview = (index: number) => previewRef.value?.open(index)

defineExpose({ addDroppedPaths, addDroppedImages: attachImages, focus })
</script>

<template>
  <div class="px-1 relative flex items-center gap-1 pbe-1 empty:hidden">
    <template v-if="chatDraft">
      <ChatWorkspaceSelect />
      <ChatConnectionStatus />
      <ChatAgentSelect
        :agent-rows="agentRows"
        :squad-rows="squadRows"
        :agents-loading="agentsLoading"
        :squads-loading="squadsLoading"
      />
    </template>

    <div
      v-if="composerEditing"
      class="flex absolute inset-x-1 h-8 top-0 -translate-y-full items-center gap-1 rounded-lg border bg-background-100 ps-2 pe-1 py-1 text-xs text-foreground-secondary"
    >
      <span class="flex-1 truncate">{{ t('chat.editingNotice') }}</span>

      <PButton
        icon-only
        size="xxs"
        variant="ghost"
        :title="t('chat.editCancel')"
        @click="emit('cancelEdit')"
      >
        <ITablerX />
      </PButton>
    </div>
  </div>

  <div
    ref="composerEl"
    class="chat-composer relative overflow-hidden flex flex-col bg-background-100 shadow-tooltip border gap-1 z-1"
    @keydown="onComposerKeydown"
    @paste.capture="onPaste"
  >
    <div v-if="chatAttachments.length" class="flex flex-wrap gap-1 px-1 first:pbs-1">
      <div v-for="(image, index) in chatAttachments" :key="image.id" class="relative">
        <button
          type="button"
          class="block rounded-lg bg-background-100 border outline-none self-focus-ring cursor-zoom-in"
          :title="t('chat.openImage')"
          @click="openPreview(index)"
        >
          <img
            :src="attachmentSrc(image)"
            alt=""
            :title="image.name"
            class="size-7 object-cover rounded-inherit"
          />
        </button>

        <PButton
          icon-only
          size="xxs"
          class="absolute -top-0.5 -end-0.5 size-5 rounded-full ring-offset-0 bg-background-100 border"
          :title="t('chat.removeImage')"
          @click="removeAttachment(image)"
        >
          <ITablerX />
        </PButton>
      </div>

      <PImagePreview ref="previewRef" mode="viewer" :data="previewItems" />
    </div>

    <p v-if="hookNotice" class="px-3 first:pbs-2 pbe-1 text-xs text-red-900">
      {{ t('chat.hookBlocked', { reason: hookNotice }) }}
    </p>

    <p
      v-if="composerNotice"
      class="px-3 first:pbs-2 pbe-1 text-xs"
      :class="composerNotice.error ? 'text-red-900' : 'text-foreground-secondary'"
    >
      {{ composerNotice.text }}
    </p>
    <p v-if="attachNotice.unreadable" class="px-3 first:pbs-2 pbe-1 text-xs text-red-900">
      {{ t('chat.imageUnreadable', { count: attachNotice.unreadable }, attachNotice.unreadable) }}
    </p>

    <p v-if="attachNotice.over" class="px-3 first:pbs-2 pbe-1 text-xs text-red-900">
      {{ t('chat.imageLimit', { max: maxChatImages }) }}
    </p>

    <p v-if="sessionRefOver" class="px-3 first:pbs-2 pbe-1 text-xs text-red-900">
      {{ t('chat.sessionRef.limit', { max: maxChatSessionRefs }) }}
    </p>

    <p v-if="agentRefOver" class="px-3 first:pbs-2 pbe-1 text-xs text-red-900">
      {{ t('chat.agentRef.limit', { max: maxChatAgentRefs }) }}
    </p>

    <p v-if="attachNotice.total" class="px-3 first:pbs-2 pbe-1 text-xs text-red-900">
      {{ t('chat.imageTotal', { max: Math.round(maxChatImagesTotalBytes / 1024 / 1024) }) }}
    </p>

    <p
      v-if="chatAttachments.length && modelSeesImages === false"
      class="px-3 text-xs first:pbs-2 pbe-1 text-foreground-secondary"
    >
      {{ t('chat.imageModelHint') }}
    </p>

    <PBorderBeam :animated="chatStreaming" variant="bottom" class="not-first:border-t">
      <PMention
        ref="mentionRef"
        :model-value="composerHtml"
        :triggers="['@', '/']"
        :rows="3.2"
        :max-rows="8"
        inline-query
        position="top"
        :placeholder="composerHint"
        :options="optionsFor"
        :close-on-invisible="false"
        :remote-filter="filterOptions"
        :search-placeholder="t('chat.mention.search')"
        :editor-attrs="{ onKeydown: onEditorKeydown }"
        @update:model-value="onInput"
        @submit="onEditorSubmit"
      >
        <template #item="{ item }">
          <div class="min-w-0 flex-1">
            <div class="truncate">
              <span
                v-for="(segment, index) in segmentsOf(String(item.display ?? item.label ?? ''))"
                :key="index"
                :class="segment.hit ? 'text-blue-900' : 'text-foreground'"
                >{{ segment.text }}</span
              >
            </div>

            <div v-if="item.description" class="text-xs truncate text-foreground-secondary">
              {{ item.description }}
            </div>
          </div>
        </template>

        <template #empty>{{ t('chat.mention.noMatch') }}</template>

        <template #prefix="{ data, trigger }">
          <component :is="mentionIconOf(data?.kind, trigger)" class="size-em mbs-px" />
        </template>
      </PMention>

      <div
        class="chat-composer-toolbar flex items-center p-1 bg-background-100 rounded-inherit gap-1"
      >
        <PDropdown position="top-start" :options="insertEntries" @change="openInsert">
          <PButton icon-only class="rounded-bl-lg" data-press-ok :title="t('chat.insert.label')">
            <ITablerPlus />
          </PButton>

          <template #item="{ item }">
            <span class="flex-1 truncate pe-4">{{ item.label }}</span>

            <span
              v-if="insertHint(item.value)"
              class="text-xs text-foreground-secondary translate-x-2"
            >
              {{ insertHint(item.value) }}
            </span>
          </template>
        </PDropdown>

        <ChatApprovalSelect v-if="!embedded" />

        <div class="flex min-w-0 items-center gap-1 me-auto">
          <span
            v-if="embedded"
            class="min-w-0 truncate px-2 text-sm text-foreground-secondary"
            :title="subagentLabel"
          >
            {{ subagentLabel }}
          </span>

          <ChatModelSelect v-else :model-value="currentModel" @update:model-value="onModelChange" />

          <PButton
            v-if="hasConversationBrowser && !embedded"
            icon-only
            variant="ghost"
            data-press-ok
            :aria-label="t('chat.showBrowser')"
            :title="t('chat.showBrowser')"
            @click="showConversationBrowser"
          >
            <ITablerWorld />
          </PButton>

          <PButton
            v-if="showSubagentsButton"
            icon-only
            variant="ghost"
            data-press-ok
            :aria-label="
              activeChat?.session.squadId
                ? t('rightPanel.squad.open')
                : t('chat.subagents.openList')
            "
            :title="
              activeChat?.session.squadId
                ? t('rightPanel.squad.open')
                : t('chat.subagents.openList')
            "
            :class="{ 'text-blue-900': subagentActiveCount > 0 }"
            @click="openSubagents"
          >
            <ITablerUsersGroup v-if="activeChat?.session.squadId" class="size-em shrink-0" />
            <ITablerRobot v-else class="size-em shrink-0" />
          </PButton>
        </div>

        <PButton
          v-if="canSendNow"
          variant="ghost"
          class="chat-send-now shrink-0 whitespace-nowrap"
          :title="t('chat.sendNowConfirm')"
          :data-agent-confirm="t('chat.sendNowConfirm')"
          @click="submit(true)"
        >
          <template #prefix>
            <ITablerBolt />
          </template>

          {{ t('chat.queueSendNow') }}

          <template #suffix>
            <span class="text-xs inline-flex items-center gap-0.5 text-foreground-secondary">
              {{ modKey }}
              <ITablerCornerDownLeft />
            </span>
          </template>
        </PButton>

        <ChatContextUsage />

        <PButton
          icon-only
          :variant="mainIsStop ? 'error-subtle' : 'primary'"
          class="rounded-br-lg"
          :title="mainButtonTitle"
          :disabled="mainIsStop ? false : sendBtnDisabled"
          :data-agent-confirm="t('chat.sendConfirm')"
          @click="onMainClick"
        >
          <PSpinner v-if="chatStopping" />
          <component v-else :is="mainIsStop ? ITablerPlayerStopFilled : actionIcon" />
        </PButton>
      </div>
    </PBorderBeam>

    <ChatModelSwitchDialog
      v-if="pendingModel"
      :target="pendingModel"
      :message-count="activeChat?.session.history.entries.length ?? 0"
      @close="pendingModel = null"
      @confirm="confirmModelSwitch"
    />

    <component
      :is="activeDialog"
      v-if="activeDialog"
      :ctx="actionContext"
      @done="activeAction = null"
    />
  </div>
</template>

<style>
.chat-composer {
  --r: 12px;
  --k: 2;
  --n: pow(2, var(--k));
  corner-shape: superellipse(var(--k));
  container-type: inline-size;
  border-radius: calc(var(--r) * (1 - pow(0.5, 1 / 2)) / (1 - pow(0.5, 1 / var(--n))));
}

.pxd-mention--editor,
.pxd-mention--editor-placeholder {
  padding: 0.55rem 0.25rem 0.25rem 0.75rem;
}

.chat-composer .pxd-mention--editor.pxd-input--border,
.chat-composer .pxd-mention--editor.pxd-input--border:hover,
.chat-composer .pxd-mention--editor.pxd-input--border:focus-within,
.chat-composer .pxd-mention--editor.pxd-input--border[data-focusing='true'] {
  border: none;
  box-shadow: none;
}

.pxd-mention--editor.pxd-input--border {
  scrollbar-gutter: stable;
}

@container (max-width: 580px) {
  .chat-send-now .min-w-0.flex,
  .chat-composer-toolbar .pxd-select .min-w-0.flex {
    display: none;
  }
}
</style>
