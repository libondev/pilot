<script setup lang="ts">
import type { WorkspaceRoot } from '../../../shared/chat/chat.js'
import type { MentionFile } from '../../../shared/chat/file-mention.js'
import type {
  ListOption,
  ListOptionEntry,
  ListOptionGroup,
  ListOptions,
  MentionSelectPayload,
} from 'pxd'
import PMention from 'pxd/components/mention'
import { escapePlainTextAsHtml, mentionHtmlToText } from 'pxd/utils/mention-html'
import { computed, ref, watch } from 'vue'
import ITablerBolt from '~icons/tabler/bolt'
import ITablerBook from '~icons/tabler/book'
import ITablerFile from '~icons/tabler/file'
import ITablerFolder from '~icons/tabler/folder'
import ITablerHourglass from '~icons/tabler/hourglass'
import ITablerInbox from '~icons/tabler/inbox'
import ITablerPlayerStopFilled from '~icons/tabler/player-stop-filled'
import ITablerSend from '~icons/tabler/send'
import ITablerTerminal2 from '~icons/tabler/terminal-2'
import { fuzzyMatch } from '../../../shared/chat/fuzzy.js'
import {
  builtinCommands,
  builtinMessage,
  builtinNamed,
  isBuiltinEnabled,
} from '../../composables/chat/builtin-commands.js'
import { chatCatalog } from '../../composables/chat/catalog.js'
import { chatCommands, loadChatCommands } from '../../composables/chat/command-catalog.js'
import { expandComposerText } from '../../composables/chat/commands.js'
import {
  chatFiles,
  loadChatFiles,
  recordChatFileUse,
  searchChatFiles,
} from '../../composables/chat/files.js'
import { chatSkills, loadChatSkills } from '../../composables/chat/skills.js'
import { chatContainers } from '../../composables/chat/state.js'
import { useChatContext } from '../../composables/chat/use-chat-context.js'
import { appSettings, setSetting } from '../../composables/use-app-settings.js'
import { useChatSessionContext } from '../../contexts/chat-session.js'
import ChatContextUsage from './ChatContextUsage.vue'
import ChatModelSelect from './ChatModelSelect.vue'

/** The composer is the input surface of the open conversation: the message box, the model picker
 * (which carries the effort slider) and the context gauge. Sending is emitted, so the page owns
 * the navigation that a conversation's first message triggers. */
const emit = defineEmits<{ send: [text: string]; cancelEdit: [] }>()

const { t } = useI18n()

// The conversation this composer belongs to, provided by the page that renders it
const chat = useChatSessionContext()
const {
  chat: activeChat,
  streaming: chatStreaming,
  compacting: chatCompacting,
  queue: chatQueue,
  composer: chatComposer,
  editing: composerEditing,
} = chat

const currentModel = computed(() => activeChat.value?.session.model)

// The gauge of the conversation this composer belongs to, not of whatever happens to be open
const {
  limit: contextLimit,
  measured,
  estimated,
  used: contextUsed,
  percent: contextPercent,
  compressible: contextCompressible,
} = useChatContext(
  () => activeChat.value?.session,
  () => chatCatalog.value.models,
)

// The box holds mention HTML so a `/` command can be a chip; the session and everything downstream
// (queue, edit resend, stored draft) keep speaking plain text.
const composerHtml = ref(escapePlainTextAsHtml(chatComposer.value))

watch(chatComposer, (value) => {
  if (mentionHtmlToText(composerHtml.value) !== value) {
    composerHtml.value = escapePlainTextAsHtml(value)
  }
})

const onInput = (html: string) => {
  composerHtml.value = html
  chatComposer.value = mentionHtmlToText(html)
}

// The suggestion popover closes on Esc before this runs, so a prevented event still belongs to it
const onEditorKeydown = (event: KeyboardEvent) => {
  if (event.defaultPrevented || event.key !== 'Escape' || !composerEditing.value) {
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

const isGroup = (entry: ListOptionEntry): entry is ListOptionGroup =>
  (entry as { type?: unknown }).type === 'group'

/** What an entry is decides its glyph in the list. */
type MentionOption = ListOption & { kind: 'builtin' | 'command' | 'skill' | 'file' | 'dir' }

const GLYPHS: Record<MentionOption['kind'], unknown> = {
  builtin: ITablerBolt,
  command: ITablerTerminal2,
  skill: ITablerBook,
  file: ITablerFile,
  dir: ITablerFolder,
}

const glyphOf = (option: ListOption) =>
  GLYPHS[(option as MentionOption).kind ?? 'file'] ?? ITablerFile

/**
 * Commands the app answers itself: two it runs, three it turns into a message for the model. They
 * are listed with the workspace's own commands, but one of those with the same name wins — the user
 * wrote it for this workspace.
 */
// Offered with the workspace's own commands; one of those with the same name wins, and one switched
// off in settings is not offered at all
const builtinOptions = (): MentionOption[] =>
  builtinCommands
    .filter(
      (command) =>
        isBuiltinEnabled(command.name) &&
        !chatCommands.value.some((entry) => entry.name === command.name) &&
        !chatSkills.value.some((skill) => skill.name === command.name),
    )
    .map((command) => ({
      label: command.name,
      value: command.name,
      description: t(`chat.builtin.${command.name}`),
      kind: 'builtin',
    }))

const commandGroups = computed<ListOptions>(() => {
  const templates = chatCommands.value.map<MentionOption>((template) => ({
    label: template.name,
    value: template.name,
    description: template.description,
    source: template.source,
    kind: 'command',
  }))
  // A template and a skill may share a name; the template is the one that wins, so the skill is
  // hidden rather than offered twice with the same outcome
  const skills = chatSkills.value
    .filter((skill) => !chatCommands.value.some((template) => template.name === skill.name))
    .map<MentionOption>((skill) => ({
      label: skill.name,
      value: skill.name,
      description: skill.description,
      kind: 'skill',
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

const fileOption = (file: MentionFile, range = ''): MentionOption => {
  const suffix = file.dir ? '' : range

  return {
    label: `${file.path}${suffix}`,
    value: `${file.path}${suffix}`,
    kind: file.dir ? 'dir' : 'file',
  }
}

const fileOptions = computed<ListOptions>(() => chatFiles.value.map((file) => fileOption(file)))

// Shown while the box is empty, and only naming the triggers that have something to offer: a
// workspace without commands drops the / part, one without files drops the @ part
const composerHint = computed(() => {
  const parts: string[] = []

  if (chatCommands.value.length || chatSkills.value.length) {
    parts.push(t('chat.hint.commands'))
  }

  if (chatFiles.value.length) {
    parts.push(t('chat.hint.files'))
  }

  return parts.join(' · ')
})

const showHint = computed(() => !chatComposer.value.trim() && !!composerHint.value)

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

  // While a reply streams the button sends by the chosen mode, which still needs text
  return !chatComposer.value.trim()
})

const mainButtonProps = computed(() => ({
  icon: true,
  class: chatStreaming.value ? 'text-red-900 bg-red-200 border-red-300 hover:bg-red-400' : '',
  disabled: mainIsStop.value ? false : sendBtnDisabled.value,
}))

const actionIcon = computed(() =>
  appSettings.value.sendMode === 'queue' && chatStreaming.value && chatComposer.value.trim()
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

const submit = () => {
  if (sendBtnDisabled.value) {
    return
  }

  const text = expandComposerText(composerHtml.value, {
    templates: chatCommands.value,
    skills: chatSkills.value,
  }).trim()

  if (!text) {
    return
  }

  // A message that starts with a built-in invokes it, unless the user switched that one off in
  // settings. The box is borrowed while a prompt is being rewritten, so there it is just text.
  const invoked = composerEditing.value ? null : /^\/(\S+)(?:\s+([\s\S]*))?$/.exec(text)
  const command = invoked?.[1] ? builtinNamed(invoked[1]) : undefined

  if (command && isBuiltinEnabled(command.name)) {
    if (command.kind === 'action') {
      chatComposer.value = ''
      void (command.name === 'compact' ? chat.compact() : chat.refreshContext())

      return
    }

    // The session clears the box as it always does; a failed send puts the message back
    emit('send', builtinMessage(command.name, invoked?.[2] ?? ''))

    return
  }

  emit('send', text)
}

// While a reply streams and the box is empty, the primary button is Stop; typing turns it back into
// a send, which goes by the chosen mode
const mainIsStop = computed(() => chatStreaming.value && !chatComposer.value.trim())

const onMainClick = () => {
  if (mainIsStop.value) {
    void chat.abort()

    return
  }

  submit()
}
</script>

<template>
  <div class="border flex flex-col bg-background-200 rounded-xl p-1 gap-1">
    <div v-if="chatQueue.length" class="flex flex-col gap-1">
      <div
        v-for="item in chatQueue"
        :key="item.id"
        class="flex items-center gap-1.5 rounded-lg border bg-background-100 ps-2 pe-1 py-1 text-xs"
      >
        <ITablerInbox class="shrink-0 text-foreground-secondary" />

        <span class="flex-1 truncate">{{ item.text }}</span>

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

    <PMention
      :model-value="composerHtml"
      :triggers="['@', '/']"
      :rows="3"
      :max-rows="8"
      position="top"
      :placeholder="composerHint"
      :options="optionsFor"
      :filter-debounce="false"
      :filter-method="filterOptions"
      :search-placeholder="t('chat.mention.search')"
      :editor-attrs="{ onKeydown: onEditorKeydown }"
      @update:model-value="onInput"
      @submit="submit"
      @select="onSelect"
    >
      <template #item="{ item }">
        <div class="min-w-0 flex items-center gap-2">
          <component :is="glyphOf(item)" class="size-3.5 shrink-0 text-foreground-secondary" />

          <div class="min-w-0 flex-1">
            <div class="truncate items-baseline flex gap-2 font-medium">
              <span
                v-for="(segment, index) in segmentsOf(String(item.label ?? ''))"
                :key="index"
                :class="segment.hit ? 'text-primary' : 'text-foreground'"
                >{{ segment.text }}</span
              >

              <span v-if="item.source" class="text-xs font-normal text-foreground-secondary">{{
                t(`chat.scope.${item.source}`)
              }}</span>
            </div>

            <div v-if="item.description" class="text-xs truncate text-foreground-secondary">
              {{ item.description }}
            </div>
          </div>
        </div>
      </template>

      <template #empty>{{ t('chat.mention.noMatch') }}</template>
    </PMention>

    <div class="flex items-center gap-1">
      <ChatModelSelect :model-value="currentModel" @update:model-value="chat.setModel" />

      <ChatContextUsage
        :usage="measured"
        :estimated="estimated"
        :used="contextUsed"
        :total="contextLimit"
        :percent="contextPercent"
        :compressible="contextCompressible"
      />

      <div class="flex-1" />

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
