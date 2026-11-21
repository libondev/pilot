<script setup lang="ts">
import type { ChatModelRef, WorkspaceRoot } from '../../../shared/chat/chat.js'
import type { MentionFile } from '../../../shared/chat/file-mention.js'
import type { CommandTemplate } from '../../../shared/commands/commands.js'
import type { GitDiscardResult } from '../../../shared/git/changes.js'
import type { ChatAttachment } from '../../composables/chat/session.js'
import type { ListOption, ListOptions } from 'pxd'
import PImagePreview from 'pxd/components/image-preview'
import PMention from 'pxd/components/mention'
import { mentionHtmlToText } from 'pxd/utils/mention-html'
import { computed, nextTick, ref, watch } from 'vue'
import ITablerBolt from '~icons/tabler/bolt'
import ITablerBook from '~icons/tabler/book'
import ITablerFile from '~icons/tabler/file'
import ITablerFolder from '~icons/tabler/folder'
import ITablerHourglass from '~icons/tabler/hourglass'
import ITablerPencil from '~icons/tabler/pencil'
import ITablerPlayerStopFilled from '~icons/tabler/player-stop-filled'
import ITablerPlus from '~icons/tabler/plus'
import ITablerSend from '~icons/tabler/send'
import ITablerTerminal2 from '~icons/tabler/terminal-2'
import { maxChatImages, maxChatImagesTotalBytes } from '../../../shared/chat/chat.js'
import { fuzzyMatch } from '../../../shared/chat/fuzzy.js'
import {
  attachmentSrc,
  clipboardImages,
  imageBytes,
  readImages,
} from '../../composables/chat/attachments.js'
import { isBuiltinEnabled } from '../../composables/chat/builtin-commands.js'
import { chatCommands, loadChatCommands } from '../../composables/chat/command-catalog.js'
import { expandComposerText, composerActionOf } from '../../composables/chat/commands.js'
import {
  chatFiles,
  loadChatFiles,
  mentionChatFiles,
  pickChatFiles,
  searchChatFiles,
} from '../../composables/chat/files.js'
import { chatSkills, loadChatSkills } from '../../composables/chat/skills.js'
import { chatContainers } from '../../composables/chat/state.js'
import { appSettings, setSetting } from '../../composables/use-app-settings.js'
import { useChatSessionContext } from '../../contexts/chat-session.js'
import { electronApi as api } from '../../ipc/electron-api.js'
import { lookupModelVision } from '../../settings/model-limits.js'
import ChatApprovalSelect from './ChatApprovalSelect.vue'
import ChatContextUsage from './ChatContextUsage.vue'
import ChatDiscardDialog from './ChatDiscardDialog.vue'
import ChatModelSelect from './ChatModelSelect.vue'
import ChatModelSwitchDialog from './ChatModelSwitchDialog.vue'
import { filterCommandGroups } from './composer-completion.js'

/** The composer is the input surface of the open conversation: the message box, the model picker
 * (which carries the effort slider) and the context gauge. Sending is emitted, so the page owns
 * the navigation that a conversation's first message triggers. */
const emit = defineEmits<{ send: [text: string, html: string]; cancelEdit: [] }>()

const { t, te } = useI18n()

// The conversation this composer belongs to, provided by the page that renders it
const chat = useChatSessionContext()
const {
  chat: activeChat,
  streaming: chatStreaming,
  stopping: chatStopping,
  waitingForThought: chatWaitingForThought,
  compacting: chatCompacting,
  queue: chatQueue,
  composer: chatComposer,
  composerHtml: sessionHtml,
  attachments: chatAttachments,
  editing: composerEditing,
} = chat

const currentModel = computed(() => activeChat.value?.session.model)

const pendingModel = ref<ChatModelRef | null>(null)

// A switch on a conversation with history starts a new cache prefix on the new model. Warn before
// paying for that; a draft has nothing cached and switches straight away.
const onModelChange = (value: ChatModelRef) => {
  const current = activeChat.value

  if (!current || !value || current.streaming) {
    return
  }

  if (
    current.session.model &&
    current.session.model.providerId === value.providerId &&
    current.session.model.modelId === value.modelId
  ) {
    return
  }

  if (!appSettings.value.modelSwitchWarning) {
    void chat.setModel(value)
    return
  }

  if (!current.session.messages.length) {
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

// Advisory only: the catalog says the model cannot see, so the box says so before a request fails.
// Looked up when there is an image to warn about, which is also what keeps the catalog unparsed until
// someone attaches one.
const modelSeesImages = ref<boolean | undefined>(undefined)
let visionLookup = 0

watch(
  () => [currentModel.value, chatAttachments.value.length > 0] as const,
  async ([model, attached]) => {
    const lookup = ++visionLookup

    if (!model || !attached) {
      modelSeesImages.value = undefined

      return
    }

    const vision = await lookupModelVision(model.modelId, {
      providerId: model.providerId,
    }).catch(() => undefined)

    // The model may have been switched again while the catalog was still parsing
    if (lookup === visionLookup) {
      modelSeesImages.value = vision
    }
  },
  { immediate: true },
)

// The box holds mention HTML so a `/` command can be a chip; everything downstream (queue, edit
// resend, the message itself) keeps speaking plain text. The session owns the markup and the text
// together, so the editor binds the same ref it writes through.
const composerHtml = sessionHtml

const MAX_HISTORY = 50

// What the box held when a message was sent, chips included: recalling the stored message instead
// would put the expanded prompt back
const sentHistory = ref<string[]>([])

// 0 is the live draft, n is n steps back into the history
let historyStep = 0
let draftBeforeRecall = ''

const composerEl = shallowRef<HTMLElement>()

/** The contenteditable the popover wraps; writing HTML or moving the caret needs the element. */
const editorOf = () =>
  composerEl.value?.querySelector<HTMLElement>('[contenteditable="true"]') ?? null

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

/** The part of the box before or after the caret, which is empty only at the edge of the text. */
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

/** Focuses the editor with the caret at the end, for actions that fill the box from elsewhere. */
const focus = () => {
  void nextTick(() => {
    const editor = editorOf()

    if (editor) {
      placeCaretAtEnd(editor)
    }
  })
}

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
    // A caret in the middle of the text belongs to the text, not to the history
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

// The suggestion popover closes on Esc before this runs, so a prevented event still belongs to it
const onEditorKeydown = (event: KeyboardEvent) => {
  if (event.defaultPrevented) {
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

  if (event.key !== 'Escape' || !composerEditing.value) {
    return
  }

  event.preventDefault()
  emit('cancelEdit')
}

// The commands, skills and files of the workspace this conversation is filed under; a draft has one
const containerRoots = computed<WorkspaceRoot[]>(
  () =>
    chatContainers.value.find((entry) => entry.id === activeChat.value?.session.containerId)
      ?.roots ?? [],
)

const rootPaths = computed(() => containerRoots.value.map((root) => root.path))

watch(
  () => rootPaths.value.join('\n'),
  () => {
    void loadChatCommands(rootPaths.value)
    void loadChatSkills(rootPaths.value)
    void loadChatFiles(containerRoots.value)
  },
  { immediate: true },
)

/** The chips a mention would insert, in the HTML shape the editor parses back into chips. */
const mentionHtmlOf = (paths: readonly string[]) =>
  paths
    .map((path) => {
      const chip = document.createElement('mention')
      chip.setAttribute('key', path)
      chip.textContent = path

      return chip.outerHTML
    })
    .join(' ')

/**
 * Chips go to the end of the box, in the order they were dropped. Written through the model value
 * rather than the editor's caret: a drop has no caret to insert at, and this survives the editor
 * having been re-rendered under us.
 */
const appendMentions = (paths: readonly string[]) => {
  if (!paths.length) {
    return
  }

  const current = composerHtml.value
  const separator = current && !/\s$/.test(mentionHtmlToText(current)) ? ' ' : ''

  writeComposer(`${current}${separator}${mentionHtmlOf(paths)}`)
}

/**
 * A drop is the user's own pick, so no ignore rule filters it here or in the main process — a
 * `.gitignore` does not get to veto a file someone dragged in by hand.
 */
const addDroppedPaths = async (paths: readonly string[]) => {
  if (!paths.length) {
    return
  }

  appendMentions(await mentionChatFiles(paths))
}

/** A drop of an image is the same gesture as a paste: the picture travels with the message. */
const attachImages = async (files: readonly File[]) => {
  if (!files.length) {
    return
  }

  const { images, dropped } = await readImages(files)

  // The main process refuses a request over this total after the box has been cleared, so the box
  // refuses the overflow first and keeps the user's text where it is
  let room =
    maxChatImagesTotalBytes -
    chatAttachments.value.reduce((sum, image) => sum + imageBytes(image), 0)
  const fitting = images.filter((image) => {
    const bytes = imageBytes(image)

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

/** What the last paste or drop left behind: unreadable files, images past a cap, or ones already there. */
const attachNotice = ref({ unreadable: 0, over: 0, total: false, duplicate: 0 })
const hookNotice = ref('')

// A built-in command that acts on the workspace instead of sending a message (`/discard`)
const discardOpen = ref(false)
const commandNotice = ref<{ text: string; error?: boolean } | null>(null)
const containerId = computed(() => chat.chat.value?.session.containerId ?? '')

const dismissAttachNotice = () => {
  attachNotice.value = { unreadable: 0, over: 0, total: false, duplicate: 0 }
}

/**
 * A paste is claimed here, in the capture phase, before the editor's own handler: that one inserts
 * the clipboard's markup as text, and a screenshot has none to insert. Anything without an image is
 * left to it untouched, and a paste into a field the editor does not own (the `@` list's search) is
 * not ours to take either.
 */
const onPaste = (event: ClipboardEvent) => {
  const editor =
    event.target instanceof Element ? event.target.closest('[contenteditable="true"]') : null

  if (!editor || !composerEl.value?.contains(editor)) {
    return
  }

  const files = clipboardImages(event.clipboardData)

  if (!files.length) {
    return
  }

  event.preventDefault()
  event.stopPropagation()
  void attachImages(files)
}

/**
 * A built-in is a row in the same list as a user's commands, so one of those with the same name has
 * already replaced it. A translated description wins over the file's own, which is what a new
 * built-in shows until someone adds the key.
 */
const descriptionOf = (command: CommandTemplate) => {
  const key = `chat.builtin.${command.name}`

  return te(key) ? t(key) : command.description
}

// Offered with the workspace's own commands; one switched off in settings is not offered at all
const builtinOptions = (): ListOption[] =>
  chatCommands.value
    .filter((command) => command.source === 'builtin' && isBuiltinEnabled(command.name))
    .map((command) => ({
      label: command.name,
      value: command.name,
      description: descriptionOf(command),
      icon: ITablerBolt,
    }))

// The switch also covers typing: a built-in turned off is plain text, not a command
const expandableTemplates = computed(() =>
  chatCommands.value.filter(
    (template) => template.source !== 'builtin' || isBuiltinEnabled(template.name),
  ),
)

const commandGroups = computed<ListOptions>(() => {
  const templates = chatCommands.value
    .filter((template) => template.source !== 'builtin')
    .map<ListOption>((template) => ({
      label: template.name,
      value: template.name,
      description: template.description,
      icon: ITablerTerminal2,
    }))
  // A template and a skill may share a name; the template is the one that wins, so the skill is
  // hidden rather than offered twice with the same outcome
  const skills = chatSkills.value
    .filter((skill) => !chatCommands.value.some((template) => template.name === skill.name))
    .map<ListOption>((skill) => ({
      label: skill.name,
      value: skill.name,
      description: skill.description,
      icon: ITablerBook,
    }))
  const builtins = builtinOptions()

  return [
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

// `@main.ts#L10-20` mentions a range: the suffix is not part of any path, so it is split off before
// the search and put back on the way in
const RANGE = /#L\d+(?:-\d+)?$/

const fileOption = (file: MentionFile, range = ''): ListOption => {
  const suffix = file.dir ? '' : range

  return {
    // What the chip is spelled with: the absolute path the tools resolve as it is
    label: `${file.path}${suffix}`,
    value: `${file.path}${suffix}`,
    // What the row shows: short enough to read, and the same spelling the highlights are cut from
    display: `${file.display}${suffix}`,
    icon: file.dir ? ITablerFolder : ITablerFile,
  }
}

const fileOptions = computed<ListOptions>(() => chatFiles.value.map((file) => fileOption(file)))

const composerHint = computed(() =>
  currentModel.value ? t('chat.hint.placeholder') : t('chat.pickModel'),
)

// What the popover is currently filtering on, so the list can mark the characters that matched
const mentionQuery = ref('')

// One popover, two subjects: `/` offers what the user can invoke, `@` offers what can be pointed at
const optionsFor = (trigger: string): ListOptions => {
  // Called when the popover opens, before anything is typed
  mentionQuery.value = ''

  return trigger === '@' ? fileOptions.value : commandGroups.value
}

// Files are searched in the main process, which holds the index: a workspace is far too big to
// filter here. Commands answer with an array so the list updates in the same tick as the keystroke.
const filterOptions = (query: string, trigger: string): ListOptions | Promise<ListOptions> => {
  mentionQuery.value = query

  if (trigger === '@') {
    const range = RANGE.exec(query)?.[0] ?? ''
    const search = range ? query.slice(0, query.length - range.length) : query

    return searchChatFiles(containerRoots.value, search).then((rows) =>
      rows.map((row) => fileOption(row, range)),
    )
  }

  return filterCommandGroups(commandGroups.value, query)
}

const mentionRef = shallowRef<InstanceType<typeof PMention>>()

/** Picked paths become chips exactly as a drop does. */
const pickFiles = async () => {
  await addDroppedPaths(await pickChatFiles())
}

/**
 * The `+` menu: the two subjects the triggers open, plus the native picker for a file someone cannot
 * name. A path picked outside the workspace is still a mention; the tools take absolute paths.
 */
const insertEntries = computed(() => [
  { label: t('chat.insert.files'), value: 'files' },
  { label: t('chat.insert.commands'), value: '/' },
  { label: t('chat.insert.context'), value: '@' },
])

/** The keystroke that opens the same list, for the entries that have one. */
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

/** The label split where the query matched, so the list can show why an entry is there. */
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

const sendBtnDisabled = computed(() => {
  if (!currentModel.value || chatCompacting.value) {
    return true
  }

  return !chatComposer.value.trim() && !chatAttachments.value.length
})

const mainButtonProps = computed(() => ({
  icon: true,
  // A pending stop stays clickable: the click is what forces it to land at once. `loading` would
  // disable the button, so the spinner is drawn by the slot instead.
  title: chatWaitingForThought.value ? t('chat.stoppingThought') : undefined,
  class:
    chatStreaming.value || chatCompacting.value
      ? 'text-red-900 bg-red-200 active:bg-red-500 border-red-300 hover:bg-red-400'
      : '',
  disabled: mainIsStop.value ? false : sendBtnDisabled.value,
}))

const actionIcon = computed(() =>
  appSettings.value.sendMode === 'queue' &&
  chatStreaming.value &&
  (chatComposer.value.trim() || chatAttachments.value.length)
    ? ITablerHourglass
    : ITablerSend,
)

// Only the two modes are options: stopping lives in the menu's footer slot, where selecting it
// cannot pollute the controlled model value
const modeOptions = computed(() => [
  {
    label: t('chat.mode.queue'),
    value: 'queue',
    description: t('chat.mode.queueDescription'),
  },
  {
    label: t('chat.mode.interject'),
    value: 'interject',
    description: t('chat.mode.interjectDescription'),
  },
])

const onModeChange = (value: unknown) => {
  if (value === 'queue' || value === 'interject') {
    void setSetting('sendMode', value)
  }
}

const submit = async () => {
  hookNotice.value = ''
  commandNotice.value = null

  // A built-in command that acts on the app runs here rather than becoming a message, and it does
  // not need a model: the box only has to hold the command itself
  const targets = { templates: expandableTemplates.value, skills: chatSkills.value }
  const action = composerActionOf(composerHtml.value, targets)

  if (action === 'discard-unstaged') {
    // The box is holding an earlier prompt: the command would throw that edit away as a side effect
    if (composerEditing.value) {
      commandNotice.value = { text: t('chat.discard.editing'), error: true }

      return
    }

    // A reply in flight may still be writing the files this would restore
    if (chatStreaming.value || chatCompacting.value) {
      commandNotice.value = { text: t('chat.discard.busy'), error: true }

      return
    }

    discardOpen.value = true

    return
  }

  if (sendBtnDisabled.value) {
    return
  }

  // A built-in command and a file the user wrote are the same thing here: a template, expanded as
  // the message is sent
  const expanded = expandComposerText(composerHtml.value, targets).trim()
  const hook = (await api?.hooks.expandPrompt(expanded)) ?? { text: expanded }

  if (hook.blockReason) {
    hookNotice.value = hook.blockReason
    return
  }

  const text = hook.text.trim()

  if (!text && !chatAttachments.value.length) {
    return
  }

  // The notice was about what the box held, and the box is on its way out
  dismissAttachNotice()

  // Recorded before the session clears the box, and before the send is known to have landed: a
  // failed send puts the same text back, which `remember` then ignores as a duplicate
  remember(composerHtml.value)
  historyStep = 0
  draftBeforeRecall = ''

  // The markup rides along so a failed send can put the chips back rather than their expansion
  emit('send', text, composerHtml.value)
}

// The dialog did the work; the command that opened it is no longer in the box
const onDiscarded = (result: GitDiscardResult) => {
  discardOpen.value = false
  chat.setComposer('', '')

  commandNotice.value = result.failures.length
    ? {
        text: t('chat.discard.failed', { count: result.failures.length }, result.failures.length),
        error: true,
      }
    : { text: t('chat.discard.done', { count: result.files }, result.files) }

  focus()
}

// Stop while a reply streams and the box is empty, or while a summary is being written.
const mainIsStop = computed(
  () =>
    chatCompacting.value ||
    (chatStreaming.value && !chatComposer.value.trim() && !chatAttachments.value.length),
)

const onMainClick = () => {
  if (mainIsStop.value) {
    // A stop that is already pending is moved by this click to land at once
    void chat.abort()

    return
  }

  submit()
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
  <div
    ref="composerEl"
    class="chat-composer overflow-hidden border flex flex-col bg-background-200 rounded-xl p-1 gap-1 relative z-1"
    @paste.capture="onPaste"
  >
    <div v-if="chatQueue.length" class="flex flex-col gap-1 max-w-full">
      <div
        v-for="item in chatQueue"
        :key="item.id"
        class="flex items-center gap-1.5 rounded-lg border bg-background-100 ps-2 pe-1 py-1 text-xs"
      >
        <ITablerMessage2Pause class="shrink-0 text-foreground-secondary" />

        <span class="flex-1 truncate">
          {{ item.display || item.text || t('chat.imageCount', { count: item.images.length }) }}
        </span>

        <PButton
          icon
          size="xxs"
          variant="ghost"
          :title="t('chat.queueSendNow')"
          @click="chat.sendQueuedNow(item.id)"
        >
          <ITablerSend />
        </PButton>

        <PButton
          icon
          size="xxs"
          variant="ghost"
          :title="t('chat.queueEdit')"
          @click="chat.editQueued(item.id)"
        >
          <ITablerPencil />
        </PButton>

        <PButton
          icon
          size="xxs"
          variant="ghost"
          :title="t('chat.queueRemove')"
          @click="chat.removeQueued(item.id)"
        >
          <ITablerX />
        </PButton>
      </div>
    </div>

    <div
      v-if="composerEditing"
      class="flex items-center gap-1 rounded-lg border bg-background-100 ps-2 pe-1 py-1 text-xs text-foreground-secondary"
    >
      <span class="flex-1 truncate">{{ t('chat.editingNotice') }}</span>

      <PButton
        icon
        size="xxs"
        variant="ghost"
        :title="t('chat.editCancel')"
        @click="emit('cancelEdit')"
      >
        <ITablerX />
      </PButton>
    </div>

    <div v-if="chatAttachments.length" class="flex flex-wrap gap-1">
      <div v-for="(image, index) in chatAttachments" :key="image.id" class="relative">
        <button
          type="button"
          class="block border rounded-lg bg-background-100 cursor-zoom-in overflow-hidden"
          :title="t('chat.openImage')"
          @click="openPreview(index)"
        >
          <img
            :src="attachmentSrc(image)"
            alt=""
            :title="image.name"
            class="size-16 object-cover"
          />
        </button>

        <PButton
          icon
          size="xxs"
          class="absolute -top-1.5 -end-1.5 size-5 rounded-full bg-background-100 border"
          :title="t('chat.removeImage')"
          @click="removeAttachment(image)"
        >
          <ITablerX />
        </PButton>
      </div>

      <PImagePreview ref="previewRef" variant="viewer" :data="previewItems" />
    </div>

    <p v-if="hookNotice" class="px-1 text-xs text-red-900">
      {{ t('chat.hookBlocked', { reason: hookNotice }) }}
    </p>

    <p
      v-if="commandNotice"
      class="px-1 text-xs"
      :class="commandNotice.error ? 'text-red-900' : 'text-foreground-secondary'"
    >
      {{ commandNotice.text }}
    </p>
    <p v-if="attachNotice.unreadable" class="px-1 text-xs text-red-900">
      {{ t('chat.imageUnreadable', { count: attachNotice.unreadable }, attachNotice.unreadable) }}
    </p>

    <p v-if="attachNotice.over" class="px-1 text-xs text-red-900">
      {{ t('chat.imageLimit', { max: maxChatImages }) }}
    </p>

    <p v-if="attachNotice.total" class="px-1 text-xs text-red-900">
      {{ t('chat.imageTotal', { max: Math.round(maxChatImagesTotalBytes / 1024 / 1024) }) }}
    </p>

    <p v-if="attachNotice.duplicate" class="px-1 text-xs text-foreground-secondary">
      {{ t('chat.imageDuplicate', { count: attachNotice.duplicate }, attachNotice.duplicate) }}
    </p>

    <p
      v-if="chatAttachments.length && modelSeesImages === false"
      class="px-1 text-xs text-foreground-secondary"
    >
      {{ t('chat.imageModelHint') }}
    </p>

    <PMention
      ref="mentionRef"
      :model-value="composerHtml"
      :triggers="['@', '/']"
      :rows="3"
      :max-rows="8"
      position="top"
      :placeholder="composerHint"
      :options="optionsFor"
      :filter-debounce="false"
      :remote-filter="filterOptions"
      :search-placeholder="t('chat.mention.search')"
      :editor-attrs="{ onKeydown: onEditorKeydown }"
      @update:model-value="onInput"
      @submit="submit"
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
    </PMention>

    <div class="flex items-center gap-1">
      <PMenu position="top-start" :options="insertEntries" @change="openInsert">
        <PButton icon variant="ghost" class="rounded-bl-lg" :title="t('chat.insert.label')">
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
      </PMenu>

      <ChatApprovalSelect />

      <ChatModelSelect :model-value="currentModel" @update:model-value="onModelChange" />

      <div class="flex-1" />

      <ChatContextUsage />

      <PSplitButton
        position="top-end"
        :options="modeOptions"
        :model-value="appSettings.sendMode"
        :main-button-props="mainButtonProps"
        :data-agent-confirm="t('chat.sendConfirm')"
        @change="onModeChange"
        @main-click="onMainClick"
      >
        <PSpinner v-if="chatStopping" />
        <component v-else :is="mainIsStop ? ITablerPlayerStopFilled : actionIcon" />
      </PSplitButton>
    </div>

    <ChatModelSwitchDialog
      :target="pendingModel"
      :message-count="activeChat?.session.messages.length ?? 0"
      @close="pendingModel = null"
      @confirm="confirmModelSwitch"
    />

    <ChatDiscardDialog
      :open="discardOpen"
      :container-id="containerId"
      @close="discardOpen = false"
      @applied="onDiscarded"
    />
  </div>
</template>

<style>
.chat-composer [data-split-button-trigger] {
  border-end-end-radius: var(--radius-lg);
}

.pxd-mention-editor {
  border-top-left-radius: var(--radius-lg);
  border-top-right-radius: var(--radius-lg);
}

.chat-composer {
  container-type: inline-size;
}

@container (max-width: 395px) {
  .chat-model-select .min-w-0.flex {
    width: 2rem;
  }
}
</style>
