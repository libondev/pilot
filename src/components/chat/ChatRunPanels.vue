<script setup lang="ts">
import type { ChatAnswers, ChatLimitDecision } from '../../../shared/chat/chat.js'
import { computed, shallowRef, watch } from 'vue'
import ITablerHelpCircle from '~icons/tabler/help-circle'
import ITablerList from '~icons/tabler/list'
import ITablerMessage2Pause from '~icons/tabler/message2-pause'
import ITablerPencil from '~icons/tabler/pencil'
import ITablerSend from '~icons/tabler/send'
import ITablerTerminal2 from '~icons/tabler/terminal-2'
import ITablerX from '~icons/tabler/x'
import { useSubagents } from '../../composables/chat/use-subagents.js'
import { useChatSessionContext } from '../../contexts/chat-session.js'
import { usePanesContext } from '../../contexts/panes.js'
import ChatBackgroundProcesses from './ChatBackgroundProcesses.vue'

type RunPanelId = 'background' | 'questionnaire' | 'todos' | 'queue'

const triggerClass =
  'inline-flex h-8 shrink-0 cursor-pointer touch-manipulation items-center gap-1.5 rounded-lg border bg-background-100 px-2.5 text-sm font-medium text-foreground self-focus-ring outline-none select-none hover:bg-background-hover active:bg-background-active'

const queueItemLabel = (item: {
  display?: string
  text: string
  imageCount: number
  sessionRefCount?: number
}) => {
  if (item.display) {
    return item.display
  }

  if (item.text) {
    return item.text
  }

  if (item.imageCount) {
    return t('chat.imageCount', { count: item.imageCount })
  }

  return t('chat.sessionRef.count', { count: item.sessionRefCount ?? 0 }, item.sessionRefCount ?? 0)
}

const chat = useChatSessionContext()
const { t } = useI18n()
const { panel } = usePanesContext()
const { todos, questionnaire, pause, streaming, queue, chat: activeChat } = chat

// Steered prompts wait in the transcript as pending bubbles; the queue panel holds only follow-ups.
const followUps = computed(() => queue.value.filter((item) => item.mode !== 'steer'))

const sessionId = computed(() => activeChat.value?.session.id)
const backgroundCount = shallowRef(0)
const { activeCount: subagentActiveCount } = useSubagents(() => sessionId.value)

const planFinished = computed(() =>
  todos.value.every((todo) => todo.status === 'completed' || todo.status === 'canceled'),
)
const showTodos = computed(() => todos.value.length > 0 && !planFinished.value)
const questionnaireLabel = computed(() => questionnaire.value?.questions[0]?.question ?? '')
const expanded = shallowRef<RunPanelId | null>(null)

const available = computed<Record<RunPanelId, boolean>>(() => ({
  background: backgroundCount.value > 0,
  questionnaire: Boolean(questionnaire.value),
  todos: showTodos.value,
  queue: followUps.value.length > 0,
}))

const openSubagents = () => {
  const id = sessionId.value

  if (id) {
    panel.open({ kind: 'subagents', sessionId: id })
  }
}

const toggle = (id: RunPanelId) => {
  expanded.value = expanded.value === id ? null : id
}

const onPanelExpand = (id: RunPanelId, open: boolean) => {
  if (!open && expanded.value === id) {
    expanded.value = null
  }
}

const answering = shallowRef(false)

const answer = async (answers: ChatAnswers) => {
  const pending = questionnaire.value

  if (!pending || answering.value) {
    return
  }

  answering.value = true

  try {
    await chat.answerQuestion(pending.requestId, answers)
  } finally {
    answering.value = false
  }
}

const limitAnswering = shallowRef(false)

const answerLimit = async (decision: ChatLimitDecision) => {
  const pending = pause.value

  if (!pending || limitAnswering.value) {
    return
  }

  limitAnswering.value = true

  try {
    await chat.answerLimit(pending.requestId, decision)
  } finally {
    limitAnswering.value = false
  }
}

watch(available, (next) => {
  const id = expanded.value

  if (id && !next[id]) {
    expanded.value = null
  }
})

watch(sessionId, () => {
  expanded.value = null
})

watch(
  () => questionnaire.value?.requestId,
  (id, previous) => {
    if (id && id !== previous) {
      expanded.value = 'questionnaire'
    }
  },
  { immediate: true },
)
</script>

<template>
  <div class="relative h-8 shrink-0">
    <div
      class="flex h-full min-w-0 items-center gap-1 overflow-x-auto overscroll-contain px-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
    >
      <button
        v-if="available.background"
        type="button"
        :class="triggerClass"
        :aria-expanded="expanded === 'background'"
        aria-controls="chat-run-panel"
        @click="toggle('background')"
      >
        <ITablerTerminal2 aria-hidden="true" class="size-sm shrink-0 -mbs-0.5" />
        <span class="truncate">{{ $t('chat.background.title') }}</span>
        <span class="tabular-nums text-xs font-medium text-foreground-secondary">
          · {{ backgroundCount }}
        </span>
      </button>

      <button
        v-if="subagentActiveCount > 0"
        type="button"
        :class="triggerClass"
        :title="$t('chat.subagents.openList')"
        @click="openSubagents"
      >
        <span aria-hidden="true" class="size-2 shrink-0 rounded-full bg-green-700 animate-pulse" />
        <span class="truncate">{{ $t('chat.subagents.title') }}</span>
        <span class="tabular-nums text-xs font-medium text-foreground-secondary">
          · {{ subagentActiveCount }}
        </span>
      </button>

      <button
        v-if="available.questionnaire"
        type="button"
        :class="triggerClass"
        :aria-expanded="expanded === 'questionnaire'"
        aria-controls="chat-run-panel"
        @click="toggle('questionnaire')"
      >
        <ITablerHelpCircle aria-hidden="true" class="size-em shrink-0" />
        <span class="max-w-56 truncate" :title="questionnaireLabel">
          {{ questionnaireLabel || $t('chat.questionnaire.title') }}
        </span>
      </button>

      <button
        v-if="available.todos"
        type="button"
        :class="triggerClass"
        :aria-expanded="expanded === 'todos'"
        aria-controls="chat-run-panel"
        @click="toggle('todos')"
      >
        <ITablerList aria-hidden="true" class="size-em shrink-0" />
        <span class="truncate">{{ $t('chat.todos.title') }}</span>
        <span class="tabular-nums text-xs font-medium text-foreground-secondary">
          · {{ todos.length }}
        </span>
      </button>

      <button
        v-if="available.queue"
        type="button"
        :class="triggerClass"
        :aria-expanded="expanded === 'queue'"
        aria-controls="chat-run-panel"
        @click="toggle('queue')"
      >
        <ITablerMessage2Pause aria-hidden="true" class="size-em shrink-0" />
        <span class="truncate">{{ $t('chat.queue.title') }}</span>
        <span class="tabular-nums text-xs font-medium text-foreground-secondary">
          · {{ followUps.length }}
        </span>
      </button>
    </div>

    <div id="chat-run-panel" class="absolute inset-x-1 bottom-full z-20 mb-1">
      <section
        v-show="expanded === 'background' && available.background"
        role="region"
        :aria-label="$t('chat.background.title')"
      >
        <ChatBackgroundProcesses
          :session-id="sessionId"
          :expand="expanded === 'background'"
          @update:expand="onPanelExpand('background', $event)"
          @update:running="backgroundCount = $event"
        />
      </section>

      <section
        v-if="expanded === 'questionnaire' && questionnaire"
        role="region"
        :aria-label="$t('chat.questionnaire.title')"
      >
        <PQuestionnaire
          :key="questionnaire.requestId"
          :data="questionnaire.questions"
          :expand="true"
          @submit="answer"
          @update:expand="onPanelExpand('questionnaire', $event)"
        />
      </section>

      <section
        v-else-if="expanded === 'todos' && showTodos"
        role="region"
        :aria-label="$t('chat.todos.title')"
      >
        <PTodoList
          readonly
          :data="todos"
          :expand="true"
          :heading="$t('chat.todos.title')"
          :clearable="!streaming"
          @clear="chat.clearTodos()"
          @update:expand="onPanelExpand('todos', $event)"
        />
      </section>

      <section
        v-else-if="expanded === 'queue' && followUps.length"
        role="region"
        :aria-label="$t('chat.queue.title')"
      >
        <PDisclosure
          :expand="true"
          content-class="p-0"
          @update:expand="onPanelExpand('queue', $event)"
        >
          <template #header>
            <ITablerMessage2Pause aria-hidden="true" class="size-em shrink-0" />
            <span class="font-medium">{{ $t('chat.queue.title') }}</span>
            <span class="tabular-nums text-xs -mbs-px font-medium -ms-0.5">
              · {{ followUps.length }}
            </span>
          </template>

          <template #default="{ contentClass }">
            <ul
              class="m-0 p-0 max-h-45 flex list-none flex-col overflow-y-auto overscroll-contain"
              :class="contentClass"
            >
              <li
                v-for="item in followUps"
                :key="item.id"
                class="flex min-h-9 items-center gap-1 py-1 pe-2 ps-2.5 text-sm not-first:border-t"
              >
                <ITablerMessage2Pause class="size-em shrink-0 text-foreground-secondary" />

                <span class="min-w-0 flex-1 truncate px-1">
                  {{ queueItemLabel(item) }}
                </span>

                <PButton
                  icon-only
                  size="xxs"
                  variant="ghost"
                  :title="$t('chat.queueSendNow')"
                  @click="chat.sendQueuedNow(item.id)"
                >
                  <ITablerSend />
                </PButton>

                <PButton
                  icon-only
                  size="xxs"
                  variant="ghost"
                  :title="$t('chat.queueEdit')"
                  @click="chat.editQueued(item.id)"
                >
                  <ITablerPencil />
                </PButton>

                <PButton
                  icon-only
                  size="xxs"
                  variant="ghost"
                  :title="$t('chat.queueRemove')"
                  @click="chat.removeQueued(item.id)"
                >
                  <ITablerX />
                </PButton>
              </li>
            </ul>
          </template>
        </PDisclosure>
      </section>
    </div>
  </div>

  <PModal
    :model-value="Boolean(pause)"
    :heading="$t('chat.pause.title')"
    :subtitle="$t('chat.pause.extensions', { left: pause?.extensionsLeft })"
    :closeable="false"
    :close-on-press-escape="false"
    :close-on-outside-click="false"
    width="420px"
  >
    <div v-if="pause" class="text-sm">
      {{
        $t(pause.reason === 'calls' ? 'chat.pause.calls' : 'chat.pause.rounds', {
          used: pause.used,
          limit: pause.limit,
        })
      }}
    </div>

    <p v-if="pause" class="mbs-1.5 text-xs text-foreground-secondary">
      {{ $t('chat.pause.unlimitedHint') }}
    </p>

    <template #footer>
      <PButton class="text-red-900" :disabled="limitAnswering" @click="answerLimit('stop')">
        {{ $t('chat.pause.stop') }}
      </PButton>

      <PButton :disabled="limitAnswering" @click="answerLimit('unlimited')">
        {{ $t('chat.pause.unlimited') }}
      </PButton>

      <PButton variant="primary" :disabled="limitAnswering" @click="answerLimit('continue')">
        {{ $t('chat.pause.continue') }}
      </PButton>
    </template>
  </PModal>
</template>
