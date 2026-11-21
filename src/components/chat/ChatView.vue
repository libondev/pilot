<script setup lang="ts">
import type {
  ChatMessage,
  ChatPart,
  ChatRollbackOutcome,
  ChatRollbackRestore,
} from '../../../shared/chat/chat.js'
import type { BubbleGroup, ListOptionEntry, TocItem, VirtualListScrollSource } from 'pxd'
import { useHotkey } from '@tanstack/vue-hotkeys'
import { computed, onMounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import ITablerChevronLeft from '~icons/tabler/chevron-left'
import ITablerChevronRight from '~icons/tabler/chevron-right'
import ITablerCopy from '~icons/tabler/copy'
import ITablerDots from '~icons/tabler/dots'
import ITablerDownload from '~icons/tabler/download'
import ITablerPlayerPlay from '~icons/tabler/player-play'
import ITablerReload from '~icons/tabler/reload'
import ITablerUpload from '~icons/tabler/upload'
import { imagesOf, outputRateOf, promptTextOf } from '../../../shared/chat/chat.js'
import { availableModels, chatCatalog, chatCatalogLoading } from '../../composables/chat/catalog.js'
import { renameChatSession, setChatArchived } from '../../composables/chat/conversations.js'
import { bindImageViewer, imageViewerItems } from '../../composables/chat/image-viewer.js'
import {
  chatContainers,
  chatSessions,
  requestError,
  sessions,
} from '../../composables/chat/state.js'
import { useChatDrop } from '../../composables/chat/use-chat-drop.js'
import { useChatTransfer } from '../../composables/chat/use-chat-transfer.js'
import { useReplyActions } from '../../composables/chat/use-reply-actions.js'
import { useContainerName } from '../../composables/layout/use-sidebar-tree.js'
import { appSettings } from '../../composables/use-app-settings.js'
import { provideChatSession } from '../../contexts/chat-session.js'
import { usePanesContext } from '../../contexts/panes.js'
import { errorText } from '../../i18n/errors.js'
import ChatComposer from './ChatComposer.vue'
import ChatFileChanges from './ChatFileChanges.vue'
import ChatImageChips from './ChatImageChips.vue'
import ChatRefreshContextDialog from './ChatRefreshContextDialog.vue'
import ChatReply from './ChatReply.vue'
import ChatRollbackDialog from './ChatRollbackDialog.vue'
import ChatRunPanels from './ChatRunPanels.vue'
import ChatTocRail from './ChatTocRail.vue'
import {
  createMessageCapabilities,
  changesFor,
  changesSeqOf,
  suggestionsFor,
} from './message-capabilities.js'

interface ChatTocEntry {
  id: string
  label: string
  index: number
}

const props = defineProps<{ sessionId?: string }>()

// The conversation this page shows; its children read the same instance through the context. The
// pieces it renders are taken apart here, so the template reads them like the module state it had.
const chat = provideChatSession()
const {
  chat: activeChat,
  streaming: chatStreaming,
  parts: chatParts,
  replyId: chatReplyId,
  loading: chatLoading,
  error: chatError,
  draft: isDraft,
  editing: composerEditing,
} = chat

// The conversation's own failure first, then one from a list-level action, which has no other place.
const bannerError = computed(
  () =>
    chatError.value ||
    (activeChat.value?.error ? errorText(activeChat.value.error) : '') ||
    rollbackFailure.value ||
    requestError.value,
)

const router = useRouter()
const { t, d } = useI18n()

const bubbleGroupRef = shallowRef<InstanceType<typeof BubbleGroup>>()
const composerRef = ref<InstanceType<typeof ChatComposer>>()

// An archived conversation is read-only: no composer, no action that cuts or extends it
const archived = computed(
  () => sessions.value.find((entry) => entry.id === props.sessionId)?.archived ?? false,
)

const restoreChat = () => {
  if (props.sessionId) {
    void setChatArchived(props.sessionId, false)
  }
}

// Dropping onto the chat is a rule of its own, in use-chat-drop.ts
const { dragActive, onDragEnter, onDragOver, onDragLeave, onDrop } = useChatDrop({
  disabled: () => archived.value,
  addImages: (files) => void composerRef.value?.addDroppedImages(files),
  addPaths: (paths) => void composerRef.value?.addDroppedPaths(paths),
})

// The sidebar knows every stored conversation; a draft is only in the open instance, which is why
// the container falls back to it when the list has nothing yet.
const currentContainerId = computed(() => {
  const listed = chatSessions.value.find((entry) => entry.id === props.sessionId)
  const open = activeChat.value?.session

  return listed?.containerId ?? (open && open.id === props.sessionId ? open.containerId : '')
})

// Wraps through the workspace, so Ctrl+W never lands back on the conversation it left
const switchConversation = () => {
  const siblings = chatSessions.value.filter(
    (entry) => entry.containerId === currentContainerId.value,
  )
  const index = siblings.findIndex((entry) => entry.id === props.sessionId)
  const next = siblings[(index + 1) % siblings.length]

  void router.push(next && next.id !== props.sessionId ? `/sessions/${next.id}` : '/')
}

useHotkey('Mod+W', switchConversation, { preventDefault: true })

const modelUnavailable = computed(() => !chatCatalogLoading.value && !availableModels.value.length)

// The one viewer of this window: a picture anywhere in the chat opens through it, so no bubble has
// to carry an overlay of its own
const imageViewer = ref<{ open: (index?: number) => void }>()

watch(
  imageViewer,
  (viewer, _previous, onCleanup) => {
    if (viewer) {
      onCleanup(bindImageViewer(viewer))
    }
  },
  { flush: 'post' },
)

// The reply being written has no finished row yet, so it rides as a synthetic last item.
const streamingItem = { id: '__streaming__', kind: 'streaming' as const }

const chatItems = computed(() => {
  const messages = activeChat.value?.session.messages ?? []

  if (!chatStreaming.value) {
    return messages
  }

  // The finished reply can land one event before `streaming` clears; hide it until then
  const pending = chatReplyId.value
    ? messages.filter((item) => item.id !== chatReplyId.value)
    : messages

  return [...pending, streamingItem]
})

const tocEntries = computed<ChatTocEntry[]>(() => {
  const entries: ChatTocEntry[] = []

  chatItems.value.forEach((item, index) => {
    if (!('kind' in item) && item.role === 'user') {
      const images = imagesOf(item).length
      entries.push({
        id: item.id,
        label: promptTextOf(item) || t('chat.imageCount', { count: images }),
        index,
      })
    }
  })

  return entries
})

const tocData = computed<TocItem[]>(() =>
  tocEntries.value.map((entry) => ({ id: entry.id, label: entry.label, level: 1 })),
)

// The outline lists only the questions, so its row indexes are remapped onto the list's.
const scrollSource = computed<VirtualListScrollSource | null>(() => {
  const source = bubbleGroupRef.value?.scrollSource

  if (!source) {
    return null
  }

  const indexes = tocEntries.value.map((entry) => entry.index)

  return {
    getOffsetForIndex: (index) => {
      const itemIndex = indexes[index]

      return itemIndex === undefined ? undefined : source.getOffsetForIndex(itemIndex)
    },
    getScrollOffset: () => source.getScrollOffset(),
    getMaxScrollOffset: () => source.getMaxScrollOffset(),
    scrollToIndex: (index, options) => {
      const itemIndex = indexes[index]

      if (itemIndex !== undefined) {
        source.scrollToIndex(itemIndex, options)
      }
    },
  }
})

// A draft has no title yet, so the header names the workspace it is about to be filed under. Reading
// it from the resolved id rather than the prop keeps that working on a session page too.
const container = computed(() =>
  chatContainers.value.find((entry) => entry.id === currentContainerId.value),
)
const containerName = useContainerName()
const { panel } = usePanesContext()

// The panel lists the workspace's own roots, which the main process resolves from this id
const openChanges = () => {
  if (currentContainerId.value) {
    panel.open({ kind: 'changes', containerId: currentContainerId.value })
  }
}

const title = computed(() => {
  const name = container.value

  return activeChat.value?.session.title || (name ? containerName(name) : '') || t('chat.untitled')
})

// Enter or blur commits; the store's broadcast brings the sidebar and this header back in step
const renameTitle = (event: Event) => {
  const input = event.target as HTMLInputElement
  const id = props.sessionId ?? activeChat.value?.session.id
  const next = input.value.trim()

  if (!id || isDraft.value || !next || next === title.value) {
    input.value = title.value

    return
  }

  void renameChatSession(id, next)
}

const open = (id: string | undefined) => {
  // Without an id the page has nothing to show: the router sends every new conversation to its draft
  if (!id) {
    return Promise.resolve()
  }

  // The conversation the first message just started is already open, and reloading it would only
  // flash the loading state over the reply. It still has to be reported: the route named it while
  // the instance was still empty.
  if (activeChat.value?.session.id === id) {
    chat.adopt(id)

    return chat.revalidate(id)
  }

  return chat.open(id)
}

const durationText = (ms: number) => {
  const seconds = ms / 1000

  if (seconds < 60) {
    return t('chat.duration', { seconds: seconds.toFixed(1) })
  }

  const total = Math.floor(seconds)
  const minutes = Math.floor(total / 60) % 60
  const rest = total % 60
  const hours = Math.floor(total / 3600)

  return hours
    ? t('chat.durationHours', { hours, minutes, seconds: rest })
    : t('chat.durationMinutes', { minutes, seconds: rest })
}

/** The reply's stored rate, localised; nothing to show when it recorded no generation time. */
const rateText = (message: ChatMessage) => {
  const rate = outputRateOf(message)

  return rate === undefined ? undefined : t('chat.outputSpeed', { rate: rate.toFixed(1) })
}

const completedText = (iso: string) => {
  const at = new Date(iso)
  const format =
    at.getFullYear() === new Date().getFullYear() ? 'messageTimeThisYear' : 'messageTime'

  return d(at, format)
}

// The URL already names this conversation, so its first message only fills the page it is on
const send = (text: string, html: string) => {
  void chat.send(text, html)
}

// A chip is sent as the user's own message; the box, its draft and its pictures are left alone
const sendSuggestion = (text: string) => {
  if (chatStreaming.value || composerEditing.value) {
    return
  }

  void chat.send(text, '', false, [], true)
}

// --- what a message offers ----------------------------------------------------------------------

const hasStoredSession = computed(() => !isDraft.value)

const isWritable = computed(() => !archived.value)

const canInspectSession = computed(() => hasStoredSession.value && isWritable.value)

const draftCatalogFailed = computed(() => isDraft.value && Boolean(chatCatalog.value.error))
const draftWithoutModel = computed(() => isDraft.value && modelUnavailable.value)

// --- what a message offers ----------------------------------------------------------------------
//
// The rules live in message-capabilities.ts; the page supplies the facts they read.

const {
  lastReplyId,
  canRegenerate,
  canContinue,
  canForkReply,
  canShowSuggestions,
  canRewind,
  canEditPrompt,
  canCopyReply,
  hasVariants,
} = createMessageCapabilities({
  items: chatItems,
  streaming: chatStreaming,
  writable: isWritable,
  editing: composerEditing,
  followUps: computed(() => appSettings.value.followUpSuggestions),
})

// --- reply actions ------------------------------------------------------------------------------

const { regenerating, regenerate, continuing, continueReply, switchingVariant, switchVariant } =
  useReplyActions({
    chat,
    sessionId: () => activeChat.value?.session.id,
    lastReplyId,
    streaming: chatStreaming,
    stickToBottom: () => bubbleGroupRef.value?.forceStickToBottom(),
  })

// --- header menu actions -------------------------------------------------------------------------

const { menuError, exporting, importing, copySessionId, exportChat, importChat } = useChatTransfer({
  sessionId: () => props.sessionId ?? activeChat.value?.session.id,
})

/**
 * The header holds one menu for the occasional actions, so a new one costs an entry instead of
 * another icon. Each keeps the condition that used to decide its button.
 */
const headerActions = computed<ListOptionEntry[]>(() => {
  const entries: ListOptionEntry[] = []

  if (canInspectSession.value) {
    entries.push({
      label: t('chat.refreshContext.title'),
      value: 'refresh',
      icon: markRaw(ITablerReload),
      disabled: chatStreaming.value,
    })
  }

  if (hasStoredSession.value) {
    entries.push({
      label: t('chat.copySessionId'),
      value: 'copy-id',
      icon: markRaw(ITablerCopy),
    })

    entries.push({
      label: t('chat.exportChat'),
      value: 'export',
      icon: markRaw(ITablerDownload),
      disabled: exporting.value,
    })
  }

  entries.push({
    label: t('chat.importChat'),
    value: 'import',
    icon: markRaw(ITablerUpload),
    disabled: importing.value,
  })

  return entries
})

const runHeaderAction = (value: unknown) => {
  if (value === 'refresh') {
    refreshConfirm.value = true
  } else if (value === 'copy-id') {
    void copySessionId()
  } else if (value === 'export') {
    void exportChat()
  } else if (value === 'import') {
    void importChat()
  }
}

// A fork copies the conversation up to this message and opens the copy; the original stays as it is
const forkingSeq = ref<number | undefined>()

const fork = async (seq: number) => {
  const sessionId = activeChat.value?.session.id

  if (!sessionId || forkingSeq.value !== undefined) {
    return
  }

  forkingSeq.value = seq
  const newId = await chat.duplicate(seq)
  forkingSeq.value = undefined

  if (newId) {
    await router.push(`/sessions/${newId}`)
  }
}

// --- rollback ------------------------------------------------------------------------------------

// Rollback cuts everything after a prompt; the files the later turns changed can come back with it
const rollbackTarget = ref<{ id: string; content: string } | null>(null)
const rollbackFailure = ref('')

const openRollback = (target: { id: string; content: string }) => {
  rollbackFailure.value = ''
  rollbackTarget.value = target
}

const rolledBack = (outcome: ChatRollbackOutcome, restore: ChatRollbackRestore) => {
  const target = rollbackTarget.value

  rollbackTarget.value = null
  chat.dropEdit()

  // The prompt only left the conversation when the messages were cut
  if (restore !== 'code') {
    chat.setComposer(target?.content ?? '')
  }

  rollbackFailure.value = outcome.failed.length
    ? t('chat.rollbackConfirm.failed', { count: outcome.failed.length })
    : ''

  // The box now holds the restored prompt, so the caret goes back there
  composerRef.value?.focus()
}

const beginEdit = (item: ChatMessage) => {
  void chat.beginEdit(item).then(() => composerRef.value?.focus())
}

const refreshConfirm = ref(false)

// Entering a conversation should leave the caret where the next turn starts, not on the sidebar
const focusComposer = () => composerRef.value?.focus()

watch(
  () => props.sessionId,
  (id) => {
    bubbleGroupRef.value?.forceStickToBottom()

    void open(id).then(focusComposer)
  },
)

onMounted(() => {
  void open(props.sessionId).then(focusComposer)
})
</script>

<template>
  <section
    class="relative h-full min-h-0 flex flex-col overflow-hidden"
    @dragenter="onDragEnter"
    @dragover="onDragOver"
    @dragleave="onDragLeave"
    @drop="onDrop"
  >
    <header class="relative flex shrink-0 items-center gap-1 border-b py-2 px-4">
      <h1 class="min-w-0 flex-1 flex items-center min-h-8">
        <input
          :value="title"
          spellcheck="false"
          autocorrect="off"
          autocomplete="off"
          autocapitalize="off"
          :disabled="isDraft"
          class="appearance-none py-1 outline-none w-full truncate text-sm font-medium text-foreground"
          @change="renameTitle"
        />
      </h1>

      <PButton
        v-if="canInspectSession"
        icon
        size="xs"
        variant="ghost"
        class="text-gray-900"
        :title="t('chat.viewChanges')"
        :aria-label="t('chat.viewChanges')"
        @click="openChanges"
      >
        <ITablerFileDiff class="text-sm" />
      </PButton>

      <PMenu position="bottom-end" :options="headerActions" @change="runHeaderAction">
        <PButton
          icon
          size="xs"
          variant="ghost"
          class="text-gray-900"
          :title="t('chat.moreActions')"
          :aria-label="t('chat.moreActions')"
        >
          <ITablerDots class="text-sm" />
        </PButton>
      </PMenu>
    </header>

    <div class="relative flex-1 min-h-0 overflow-hidden">
      <ChatTocRail :data="tocData" :source="scrollSource" />

      <PNote v-if="draftCatalogFailed" variant="error" class="mx-2 mbs-2">
        {{ errorText(chatCatalog.error) }}
      </PNote>

      <PNote v-else-if="draftWithoutModel" variant="warning" class="mx-2 mbs-2">
        {{ t('chat.noModels') }}

        <template #action>
          <PLinkButton href="/settings">{{ t('chat.configure') }}</PLinkButton>
        </template>
      </PNote>

      <PNote v-if="bannerError" variant="error" class="mx-2 mbs-2">{{ bannerError }}</PNote>

      <PNote v-if="menuError" variant="error" class="mx-2 mbs-2">{{ menuError }}</PNote>

      <PBubbleGroup
        ref="bubbleGroupRef"
        class="min-h-0 flex-1 h-full scrollbar-gutter-stable"
        data-key="id"
        :item-size="80"
        :data="chatItems"
      >
        <template #item="{ item }">
          <PBubble
            v-if="item.kind === 'streaming'"
            role="assistant"
            variant="ghost"
            class="min-h-[4.25rem]"
          >
            <ChatReply
              v-if="chatParts.length"
              :message-id="chatReplyId ?? '__streaming__'"
              :parts="chatParts"
              streaming
            />
            <PShimmerText
              v-else
              variant="tonic"
              :text="t('chat.waiting')"
              class="text-foreground-secondary text-sm"
            />
          </PBubble>

          <!-- Not memoized by id: a variant switch rewrites this row's parts under the same id -->
          <PBubble
            v-else
            :role="item.role"
            :variant="item.role === 'user' ? 'secondary' : 'ghost'"
            class="min-h-[4.25rem]"
          >
            <ChatReply v-if="item.role === 'assistant'" :message-id="item.id" :parts="item.parts" />

            <div v-else class="flex flex-col gap-2">
              <template v-if="promptTextOf(item)">{{ promptTextOf(item) }}</template>

              <ChatImageChips
                v-if="imagesOf(item).length"
                :message-id="item.id"
                :parts="imagesOf(item)"
              />
            </div>

            <PNote v-if="item.stopped" variant="default" class="not-first:mbs-2">
              {{ t('chat.stopped') }}
            </PNote>

            <PNote v-else-if="item.interrupted" variant="warning" class="not-first:mbs-2">
              {{ t('chat.interrupted') }}
            </PNote>

            <PNote v-else-if="item.error" variant="error" class="not-first:mbs-2">
              {{ errorText(item.error) }}
            </PNote>

            <template v-if="item.role === 'assistant'" #footer>
              <ChatFileChanges
                v-if="changesFor(item).length"
                :files="changesFor(item)"
                :seq="changesSeqOf(item)"
                class="w-full mbe-3 ps-2"
              />

              <div v-if="canShowSuggestions(item)" class="flex flex-wrap gap-1.5 ps-2 -mbs-1 mbe-3">
                <PButton
                  v-for="suggestion in suggestionsFor(item)"
                  :key="suggestion.text"
                  size="xs"
                  shape="rounded"
                  @click="sendSuggestion(suggestion.text)"
                >
                  {{ suggestion.label }}
                </PButton>
              </div>

              <div
                class="flex items-center gap-1 text-foreground-secondary flex-wrap ps-2.5 -mbs-2"
              >
                <template v-if="hasVariants(item)">
                  <PButton
                    icon
                    size="xxs"
                    variant="ghost"
                    :disabled="switchingVariant || chatStreaming"
                    :title="t('chat.previousVersion')"
                    @click="switchVariant(item.id, -1, $event)"
                  >
                    <ITablerChevronLeft class="text-gray-900" />
                  </PButton>

                  <span class="meta-info-item">
                    {{ (item.variantIndex ?? 0) + 1 }} / {{ item.variantCount }}
                  </span>

                  <PButton
                    icon
                    size="xxs"
                    variant="ghost"
                    :disabled="switchingVariant || chatStreaming"
                    :title="t('chat.nextVersion')"
                    @click="switchVariant(item.id, 1, $event)"
                  >
                    <ITablerChevronRight class="text-gray-900" />
                  </PButton>
                </template>

                <PCopyButton
                  v-if="canCopyReply(item)"
                  icon
                  size="xxs"
                  variant="ghost"
                  class="text-gray-900"
                  :title="t('chat.copy')"
                  :content="item.content"
                />

                <PButton
                  v-if="canRegenerate(item)"
                  icon
                  size="xxs"
                  variant="ghost"
                  :disabled="regenerating"
                  :title="t('chat.regenerate')"
                  @click="regenerate(item.id)"
                >
                  <ITablerRefresh class="text-gray-900" />
                </PButton>

                <PButton
                  v-if="canContinue(item)"
                  icon
                  size="xxs"
                  variant="ghost"
                  :disabled="continuing"
                  :title="t('chat.continue')"
                  @click="continueReply(item.id)"
                >
                  <ITablerPlayerPlay class="text-gray-900" />
                </PButton>

                <PButton
                  v-if="canForkReply(item)"
                  icon
                  size="xxs"
                  variant="ghost"
                  :disabled="forkingSeq !== undefined"
                  :title="t('chat.fork')"
                  @click="fork(item.seq)"
                >
                  <ITablerGitFork class="text-gray-900" />
                </PButton>

                <span v-if="item.durationMs" class="meta-info-item ms-1">
                  {{ durationText(item.durationMs) }}
                </span>

                <span v-if="rateText(item)" class="meta-info-item">
                  {{ rateText(item) }}
                </span>

                <span v-if="item.model" class="meta-info-item">
                  {{ item.model.providerId }}/{{ item.model.modelId }}
                </span>

                <span class="meta-info-item">{{ completedText(item.createdAt) }}</span>
              </div>
            </template>

            <template v-else-if="item.role === 'user'" #footer>
              <PButton
                v-if="canRewind"
                icon
                size="xxs"
                variant="ghost"
                class="text-gray-900"
                :title="t('chat.rollback')"
                @click="openRollback({ id: item.id, content: promptTextOf(item) })"
              >
                <ITablerArrowBackUp />
              </PButton>

              <PButton
                v-if="canEditPrompt(item)"
                icon
                size="xxs"
                variant="ghost"
                class="text-gray-900"
                :title="t('chat.editMessage')"
                @click="beginEdit(item)"
              >
                <ITablerPencil />
              </PButton>

              <PCopyButton
                icon
                size="xxs"
                variant="ghost"
                class="text-gray-900"
                :content="promptTextOf(item)"
                :title="t('chat.copy')"
              />
            </template>
          </PBubble>
        </template>
      </PBubbleGroup>
    </div>

    <div class="max-w-[60rem] flex flex-col px-2 pbe-2 gap-1 mx-auto w-full">
      <PNote v-if="archived" :text="t('chat.archivedNotice')">
        <template #action>
          <PButton size="xs" @click="restoreChat">{{ t('chat.unarchive') }}</PButton>
        </template>
      </PNote>
      <template v-else>
        <ChatRunPanels />

        <ChatComposer ref="composerRef" @send="send" @cancel-edit="chat.cancelEdit" />
      </template>
    </div>

    <div
      v-if="dragActive"
      class="pointer-events-none absolute inset-2 z-20 flex items-center justify-center rounded-lg border-2 border-dashed border-primary bg-background-200/95 p-4 text-center text-sm text-foreground-secondary"
    >
      {{ t('chat.dropFiles') }}
    </div>

    <ChatRollbackDialog
      :target="rollbackTarget"
      @close="rollbackTarget = null"
      @applied="rolledBack"
    />

    <ChatRefreshContextDialog :open="refreshConfirm" @close="refreshConfirm = false" />

    <PLoadingMask v-if="chatLoading" :text="t('chat.loading')" />

    <PImagePreview ref="imageViewer" variant="viewer" :data="imageViewerItems" />
  </section>
</template>

<style>
.pxd-stick-to-bottom .pxd-fader--item,
.pxd-stick-to-bottom--content {
  --container-max-width: 58rem;
  max-width: var(--container-max-width);
  margin-inline: auto;
}

[data-role='assistant'] .pxd-bubble--content,
[data-role='assistant'] .pxd-bubble--wrapper {
  width: 100%;
}

[data-role='assistant'] .pxd-bubble--content {
  overflow: clip;
}

/* The footer is a row in pxd; the turn's file summary takes a line of its own, which leaves the
   actions and the meta the width they had */
[data-role='assistant'] .pxd-bubble--footer {
  flex-wrap: wrap;
}

.pxd-bubble-group--item:has(details[open]) {
  z-index: 1;
}

.pxd-mention--chip {
  max-width: 16rem;
}

.meta-info-item + .meta-info-item::before {
  content: '·';
  display: inline-block;
  margin-inline-start: 2px;
  margin-inline-end: 6px;
}
</style>
