<script setup lang="ts">
import type { WorkspaceRoot } from '../../../shared/chat/chat.js'
import type { MentionFile } from '../../../shared/chat/file-mention.js'
import type { CommandTemplate } from '../../../shared/commands/commands.js'
import type { ChatAttachment } from '../../composables/chat/session.js'
import type {
  ListOption,
  ListOptionEntry,
  ListOptionGroup,
  ListOptions,
  MentionSelectPayload,
} from 'pxd'
import PImagePreview from 'pxd/components/image-preview'
import PMention from 'pxd/components/mention'
import { escapePlainTextAsHtml, mentionHtmlToText } from 'pxd/utils/mention-html'
import { computed, nextTick, ref, watch } from 'vue'
import ITablerBolt from '~icons/tabler/bolt'
import ITablerBook from '~icons/tabler/book'
import ITablerFile from '~icons/tabler/file'
import ITablerFolder from '~icons/tabler/folder'
import ITablerHourglass from '~icons/tabler/hourglass'
import ITablerPencil from '~icons/tabler/pencil'
import ITablerPlayerStopFilled from '~icons/tabler/player-stop-filled'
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
import { expandComposerText } from '../../composables/chat/commands.js'
import {
  chatFiles,
  loadChatFiles,
  mentionChatFiles,
  recordChatFileUse,
  searchChatFiles,
} from '../../composables/chat/files.js'
import { chatSkills, loadChatSkills } from '../../composables/chat/skills.js'
import { chatContainers } from '../../composables/chat/state.js'
import { useChatModes } from '../../composables/chat/use-chat-modes.js'
import { appSettings, setSetting } from '../../composables/use-app-settings.js'
import { useChatSessionContext } from '../../contexts/chat-session.js'
import { lookupModelVision } from '../../settings/model-limits.js'
import ChatApprovalSelect from './ChatApprovalSelect.vue'
import ChatContextUsage from './ChatContextUsage.vue'
import ChatModelSelect from './ChatModelSelect.vue'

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
  compacting: chatCompacting,
  queue: chatQueue,
  composer: chatComposer,
  composerHtml: sessionHtml,
  attachments: chatAttachments,
  editing: composerEditing,
} = chat

const currentModel = computed(() => activeChat.value?.session.model)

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
// resend, the message itself) keeps speaking plain text.
const composerHtml = ref(sessionHtml.value || escapePlainTextAsHtml(chatComposer.value))

/** Only HTML that carries chips is worth storing: plain text can be escaped back into place. */
const markupOf = (html: string) => {
  const text = mentionHtmlToText(html)

  return html === escapePlainTextAsHtml(text) ? '' : html
}

watch(sessionHtml, (html) => {
  if (html && html !== composerHtml.value) {
    composerHtml.value = html
  }
})

watch(chatComposer, (value) => {
  if (mentionHtmlToText(composerHtml.value) !== value) {
    composerHtml.value = sessionHtml.value || escapePlainTextAsHtml(value)
  }
})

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
  composerHtml.value = html
  chat.setComposer(mentionHtmlToText(html), markupOf(html))
  historyStep = 0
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
  composerHtml.value = html
  chat.setComposer(mentionHtmlToText(html), markupOf(html))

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

  const mentions = await mentionChatFiles(paths)

  for (const mention of mentions) {
    recordChatFileUse(containerRoots.value, mention)
  }

  appendMentions(mentions)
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

const isGroup = (entry: ListOptionEntry): entry is ListOptionGroup =>
  (entry as { type?: unknown }).type === 'group'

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

// The placeholder is the box's only voice, so it names a trigger only when that trigger has something
// to offer, and says why sending is impossible when no model is picked yet
const composerHint = computed(() => {
  if (!currentModel.value) {
    return t('chat.pickModel')
  }

  const parts: string[] = []

  if (chatCommands.value.length || chatSkills.value.length) {
    parts.push(t('chat.hint.commands'))
  }

  if (chatFiles.value.length) {
    parts.push(t('chat.hint.files'))
  }

  return parts.join(' · ')
})

// What the popover is currently filtering on, so the list can mark the characters that matched
const mentionQuery = ref('')

// One popover, two subjects: `/` offers what the user can invoke, `@` offers what can be pointed at
const optionsFor = (trigger: string): ListOptions => {
  // Called when the popover opens, before anything is typed
  mentionQuery.value = ''

  return trigger === '@' ? fileOptions.value : commandGroups.value
}

const scoreOf = (option: ListOption, needle: string) => {
  const match = fuzzyMatch(String(option.label ?? ''), needle)

  if (match) {
    return match.score
  }

  // A command can also be found by what it does, which only beats no match at all
  return option.description?.toLowerCase().includes(needle) ? 1 : 0
}

const filterGroups = (query: string): ListOptions => {
  const needle = query.trim().toLowerCase()

  if (!needle) {
    return commandGroups.value
  }

  return commandGroups.value.flatMap<ListOptionEntry>((entry) => {
    if (!isGroup(entry)) {
      return scoreOf(entry, needle) > 0 ? [entry] : []
    }

    const options = entry.options
      .map((option) => ({ option, score: scoreOf(option, needle) }))
      .filter((scored) => scored.score > 0)
      .sort((left, right) => right.score - left.score)
      .map((scored) => scored.option)

    return options.length ? [{ ...entry, options }] : []
  })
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

  return filterGroups(query)
}

const onSelect = (payload: MentionSelectPayload) => {
  if (payload.trigger === '@') {
    recordChatFileUse(containerRoots.value, payload.key)
  }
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

  // Images alone are a prompt too: a screenshot often needs no words
  return !chatComposer.value.trim() && !chatAttachments.value.length
})

const mainButtonProps = computed(() => ({
  icon: true,
  class: chatStreaming.value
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

// The agent mode of the conversation itself: plan researches, agent applies, debug investigates.
const { modes: chatModes } = useChatModes()

const agentModeOptions = computed(() =>
  chatModes.value.map((mode) => ({
    value: mode.id,
    label: mode.label,
    ...(mode.description ? { description: mode.description } : {}),
  })),
)

// A mode whose file was deleted falls back to the full-tool default. Before the list has arrived the
// stored id is shown as it is: falling back to agent there would let a click overwrite the mode the
// conversation is actually in.
const agentMode = computed(() => {
  const current = activeChat.value?.session.mode ?? 'agent'

  return !agentModeOptions.value.length ||
    agentModeOptions.value.some((option) => option.value === current)
    ? current
    : 'agent'
})

const onAgentModeChange = (value: unknown) => {
  if (typeof value === 'string' && value.length > 0) {
    void chat.setMode(value)
  }
}

const submit = () => {
  if (sendBtnDisabled.value) {
    return
  }

  // A built-in command and a file the user wrote are the same thing here: a template, expanded as
  // the message is sent
  const text = expandComposerText(composerHtml.value, {
    templates: expandableTemplates.value,
    skills: chatSkills.value,
  }).trim()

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

// While a reply streams and the box is empty, the primary button is Stop; typing turns it back into
// a send, which goes by the chosen mode
// Images being staged are something to send, so the button stays a send even with no text
const mainIsStop = computed(
  () => chatStreaming.value && !chatComposer.value.trim() && !chatAttachments.value.length,
)

const onMainClick = () => {
  if (mainIsStop.value) {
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
    class="border flex flex-col bg-background-200 rounded-xl p-1 gap-1 relative z-1"
    @paste.capture="onPaste"
  >
    <div v-if="chatQueue.length" class="flex flex-col gap-1">
      <div
        v-for="item in chatQueue"
        :key="item.id"
        class="flex items-center gap-1.5 rounded-lg border bg-background-100 ps-2 pe-1 py-1 text-xs"
      >
        <ITablerMessage2Pause class="shrink-0 text-foreground-secondary" />

        <span class="flex-1 truncate">
          {{ item.text || t('chat.imageCount', { count: item.images.length }) }}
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

    <div v-if="chatAttachments.length" class="flex flex-wrap gap-1.5">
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
      @select="onSelect"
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

          <div v-if="item.description" class="text-[0.8125rem] truncate text-foreground-secondary">
            {{ item.description }}
          </div>
        </div>
      </template>

      <template #empty>{{ t('chat.mention.noMatch') }}</template>
    </PMention>

    <div class="flex items-center gap-1.5">
      <PSelect
        class="w-max"
        variant="ghost"
        position="top-start"
        max-width="280"
        :suffix-icon="false"
        :model-value="agentMode"
        :options="agentModeOptions"
        :aria-label="t('chat.agentMode')"
        @update:model-value="onAgentModeChange"
      >
        <template #prefix>
          <ITablerBlendMode />
        </template>
      </PSelect>

      <ChatApprovalSelect />

      <div class="flex-1" />

      <ChatModelSelect :model-value="currentModel" @update:model-value="chat.setModel" />

      <ChatContextUsage />

      <PSplitButton
        position="top-end"
        :options="modeOptions"
        :model-value="appSettings.sendMode"
        :main-button-props="mainButtonProps"
        @change="onModeChange"
        @main-click="onMainClick"
      >
        <component :is="mainIsStop ? ITablerPlayerStopFilled : actionIcon" />
      </PSplitButton>
    </div>
  </div>
</template>
