<script setup lang="ts">
import type {
  ChatMessage,
  ChatRollbackOutcome,
  ChatRollbackRestore,
} from '../../../shared/chat/chat.js'
import type { AnchorItem, BubbleGroup, ListOptionEntry, VirtualListScrollSource } from 'pxd'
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
import ITablerWand from '~icons/tabler/wand'
import {
  defaultChatContainerId,
  imagesOf,
  outputRateOf,
  promptTextOf,
} from '../../../shared/chat/chat.js'
import { availableModels, chatCatalog, chatCatalogLoading } from '../../composables/chat/catalog.js'
import {
  renameChatSession,
  regenerateChatTitle,
  setChatArchived,
} from '../../composables/chat/conversations.js'
import { bindImageViewer, imageViewerItems } from '../../composables/chat/image-viewer.js'
import {
  chatContainers,
  chatSessions,
  containerOf,
  requestError,
  sessions,
} from '../../composables/chat/state.js'
import { useChatDrop } from '../../composables/chat/use-chat-drop.js'
import { useChatTransfer } from '../../composables/chat/use-chat-transfer.js'
import { useDraftWorkspaceSwitch } from '../../composables/chat/use-draft-workspace-switch.js'
import { useReplyActions } from '../../composables/chat/use-reply-actions.js'
import { useContainerName } from '../../composables/layout/use-sidebar-tree.js'
import { appSettings } from '../../composables/use-app-settings.js'
import { useMessageTime } from '../../composables/use-message-time.js'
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
import ChatWorkspaceReplaceDialog from './ChatWorkspaceReplaceDialog.vue'
import ChatWorkspaceSelect from './ChatWorkspaceSelect.vue'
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

// Provided here; the children read the same instance through the context.
const chat = provideChatSession()
const {
  chat: activeChat,
  streaming: chatStreaming,
  switching: chatSwitching,
  parts: chatParts,
  replyId: chatReplyId,
  loading: chatLoading,
  error: chatError,
  draft: isDraft,
  editing: composerEditing,
} = chat

const {
  pendingReplace,
  switching: switchingWorkspace,
  switchTo,
  confirmReplace,
} = useDraftWorkspaceSwitch(chat)

// The conversation's own failure first, then a list-level one, which has no other place to show.
const bannerError = computed(
  () =>
    chatError.value ||
    (activeChat.value?.error ? errorText(activeChat.value.error) : '') ||
    rollbackFailure.value ||
    requestError.value,
)

const router = useRouter()
const { t } = useI18n()

const bubbleGroupRef = shallowRef<InstanceType<typeof BubbleGroup>>()
const composerRef = ref<InstanceType<typeof ChatComposer>>()

// An archived conversation is read-only: no composer, no action that cuts or extends it
const archived = computed(
  () =>
    sessions.value.find((entry) => entry.id === activeChat.value?.session.id)?.archived ?? false,
)

const restoreChat = () => {
  const id = activeChat.value?.session.id

  if (id) {
    void setChatArchived(id, false)
  }
}

const { dragActive, onDragEnter, onDragOver, onDragLeave, onDrop } = useChatDrop({
  disabled: () => archived.value,
  addImages: (files) => void composerRef.value?.addDroppedImages(files),
  addPaths: (paths) => void composerRef.value?.addDroppedPaths(paths),
})

// A draft is only in the open instance, not in the sidebar's list, so the container falls back to it.
const currentContainerId = computed(() => {
  const open = activeChat.value?.session

  if (!open) {
    return ''
  }

  const stored = chatSessions.value.find((entry) => entry.id === open.id)?.containerId

  if (stored) {
    return stored
  }

  // A removed workspace is moved to the default one; never name an id the selector cannot resolve
  if (
    chatContainers.value.length &&
    !chatContainers.value.some((entry) => entry.id === open.containerId)
  ) {
    return defaultChatContainerId
  }

  return open.containerId
})

// The store moves a conversation out of a removed workspace and broadcasts the list; the open state
// follows here, so the title and selector do not name a workspace that no longer exists.
watch(
  [() => activeChat.value?.session.containerId, chatContainers, chatStreaming, chatSwitching],
  ([containerId, containers]) => {
    if (!containerId || !containers.length) {
      return
    }

    if (containers.some((entry) => entry.id === containerId)) {
      return
    }

    chat.rehomeContainer(defaultChatContainerId)
  },
  { immediate: true },
)

const modelUnavailable = computed(() => !chatCatalogLoading.value && !availableModels.value.length)

// The one viewer of this window: a picture anywhere in the chat opens through it.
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

const tocData = computed<AnchorItem[]>(() =>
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

// A draft has no title, so the header names its workspace; the resolved id keeps that working on a
// session page too.
const container = computed(() => containerOf(currentContainerId.value))
const containerName = useContainerName()
const { panel } = usePanesContext()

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
  const id = activeChat.value?.session.id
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

  // The first message's conversation is already open, and reloading it would flash the loading state
  // over the reply. It still has to be adopted: the route named it while the instance was empty.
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

/** Localised; `undefined` when the message recorded no generation time. */
const rateText = (message: ChatMessage) => {
  const rate = outputRateOf(message)

  return rate === undefined ? undefined : t('chat.outputSpeed', { rate: rate.toFixed(1) })
}

const messageTime = useMessageTime()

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
// The rules live in message-capabilities.ts; the page supplies the facts they read.

const hasStoredSession = computed(() => !isDraft.value)

const isWritable = computed(() => !archived.value)

const canInspectSession = computed(() => hasStoredSession.value && isWritable.value)

const draftCatalogFailed = computed(() => isDraft.value && Boolean(chatCatalog.value.error))
const draftWithoutModel = computed(() => isDraft.value && modelUnavailable.value)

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
  sessionId: () => activeChat.value?.session.id,
})

const retitling = ref(false)

const regenerateTitle = async () => {
  const id = activeChat.value?.session.id

  if (!id || retitling.value) {
    return
  }

  requestError.value = ''
  retitling.value = true

  try {
    await regenerateChatTitle(id)
  } finally {
    retitling.value = false
  }
}

/** One header menu for the occasional actions, so a new one costs an entry, not an icon. */
const headerActions = computed<ListOptionEntry[]>(() => {
  const entries: ListOptionEntry[] = []

  if (canInspectSession.value) {
    entries.push({
      label: t('chat.refreshContext.title'),
      value: 'refresh',
      icon: markRaw(ITablerReload),
      disabled: chatStreaming.value,
    })

    entries.push({
      label: retitling.value ? t('chat.regeneratingTitle') : t('chat.regenerateTitle'),
      value: 'regenerate-title',
      icon: markRaw(ITablerWand),
      disabled: retitling.value,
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
  if (value === 'regenerate-title') {
    void regenerateTitle()
  } else if (value === 'refresh') {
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

  composerRef.value?.focus()
}

const beginEdit = (item: ChatMessage) => {
  void chat.beginEdit(item).then(() => composerRef.value?.focus())
}

const refreshConfirm = ref(false)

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
    <header class="relative flex shrink-0 items-center gap-1 border-b py-2 ps-3 pe-2">
      <h1 class="min-w-0 flex-1 flex items-center min-h-8">
        <ChatWorkspaceSelect
          v-if="isDraft"
          :model-value="currentContainerId"
          :disabled="chatStreaming || chatSwitching || switchingWorkspace"
          @change="switchTo"
        />

        <input
          v-else
          :value="title"
          spellcheck="false"
          autocorrect="off"
          autocomplete="off"
          autocapitalize="off"
          class="appearance-none p-1 outline-none w-full truncate text-sm font-medium text-foreground"
          @change="renameTitle"
        />
      </h1>

      <PButton
        v-if="canInspectSession"
        icon-only
        size="xs"
        variant="ghost"
        class="text-gray-900"
        :title="t('chat.viewChanges')"
        :aria-label="t('chat.viewChanges')"
        @click="openChanges"
      >
        <ITablerFileDiff class="text-sm" />
      </PButton>

      <PDropdown position="bottom-end" :options="headerActions" @change="runHeaderAction">
        <PButton
          icon-only
          size="xs"
          variant="ghost"
          class="text-gray-900"
          :title="t('chat.moreActions')"
          :aria-label="t('chat.moreActions')"
        >
          <ITablerDots class="text-sm" />
        </PButton>
      </PDropdown>
    </header>

    <div class="relative flex-1 min-h-0 overflow-hidden">
      <ChatTocRail :data="tocData" :source="scrollSource" />

      <PAlert v-if="draftCatalogFailed" variant="error" class="mx-2 mbs-2">
        {{ errorText(chatCatalog.error) }}
      </PAlert>

      <PAlert v-else-if="draftWithoutModel" variant="warning" class="mx-2 mbs-2">
        {{ t('chat.noModels') }}

        <template #action>
          <PLinkButton size="xs" href="/settings">{{ t('chat.configure') }}</PLinkButton>
        </template>
      </PAlert>

      <PAlert v-if="bannerError" variant="error" class="mx-2 mbs-2">{{ bannerError }}</PAlert>

      <PAlert v-if="menuError" variant="error" class="mx-2 mbs-2">{{ menuError }}</PAlert>

      <PBubbleGroup
        ref="bubbleGroupRef"
        class="min-h-0 flex-1 h-full scrollbar-gutter-stable"
        data-key="id"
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

            <PAlert v-if="item.stopped" variant="default" class="not-first:mbs-2">
              {{ t('chat.stopped') }}
            </PAlert>

            <PAlert v-else-if="item.interrupted" variant="warning" class="not-first:mbs-2">
              {{ t('chat.interrupted') }}
            </PAlert>

            <PAlert v-else-if="item.error" variant="error" class="not-first:mbs-2">
              {{ errorText(item.error) }}
            </PAlert>

            <template v-if="item.role === 'assistant'" #footer>
              <ChatFileChanges
                v-if="changesFor(item).length"
                :files="changesFor(item)"
                :seq="changesSeqOf(item)"
                class="mbe-3 ps-2"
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
                class="flex items-center gap-1 text-foreground-secondary flex-wrap ps-1.25 -mbs-2"
              >
                <template v-if="hasVariants(item)">
                  <PButton
                    icon-only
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
                    icon-only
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
                  icon-only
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
                  icon-only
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
                  icon-only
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

                <span class="meta-info-item">{{ messageTime(item.createdAt) }}</span>
              </div>
            </template>

            <template v-else-if="item.role === 'user'" #footer>
              <PButton
                v-if="canRewind"
                icon-only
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
                icon-only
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

    <div class="max-w-[60rem] flex flex-col px-1.5 pbe-1.5 gap-1 mx-auto w-full">
      <PAlert v-if="archived" :text="t('chat.archivedNotice')">
        <template #action>
          <PButton size="xs" @click="restoreChat">{{ t('chat.unarchive') }}</PButton>
        </template>
      </PAlert>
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

    <ChatWorkspaceReplaceDialog
      :target="pendingReplace"
      @close="pendingReplace = null"
      @confirm="confirmReplace"
    />

    <PLoadingMask v-if="chatLoading" :text="t('chat.loading')" />

    <PImagePreview ref="imageViewer" mode="viewer" :data="imageViewerItems" />
  </section>
</template>

<style>
.pxd-stick-to-bottom .pxd-fader--item,
.pxd-stick-to-bottom--content {
  --container-max-width: 58rem;
  max-width: var(--container-max-width);
  margin-inline: auto;
}

.pxd-stick-to-bottom--wrapper {
  padding-inline: 0.75rem;
}

[data-role='assistant'] .pxd-bubble--content,
[data-role='assistant'] .pxd-bubble--wrapper {
  width: 100%;
}

[data-role='assistant'] .pxd-bubble--content {
  overflow: clip;
}

[data-role='assistant'] .pxd-bubble--footer {
  flex-wrap: wrap;
}

.pxd-mention--editor,
.pxd-bubble--content {
  font-size: 0.9375rem;
}

.pxd-bubble-group--item:has(details[open]) {
  z-index: 1;
}

.pxd-bubble-group--item {
  content-visibility: auto;
  contain-intrinsic-size: auto 120px;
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
