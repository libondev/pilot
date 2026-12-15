<script setup lang="ts">
import type { ChatAnswers, ChatLimitDecision } from '../../../shared/chat/chat.js'
import { computed, shallowRef } from 'vue'
import { useChatSessionContext } from '../../contexts/chat-session.js'

const chat = useChatSessionContext()
const { todos, questionnaire, pause, streaming, queue } = chat

const planFinished = computed(() =>
  todos.value.every((todo) => todo.status === 'completed' || todo.status === 'canceled'),
)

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
</script>

<template>
  <div class="relative h-10 shrink-0">
    <div class="absolute inset-x-1 bottom-0 z-10 flex flex-col gap-1 rounded-xl shadow-tooltip">
      <section v-if="questionnaire" role="region" :aria-label="$t('chat.questionnaire.title')">
        <PQuestionnaire
          :key="questionnaire.requestId"
          :data="questionnaire.questions"
          @submit="answer"
        />
      </section>

      <section
        v-else-if="todos.length && !planFinished"
        role="region"
        :aria-label="$t('chat.todos.title')"
      >
        <PTodoList
          readonly
          :data="todos"
          :heading="$t('chat.todos.title')"
          :clearable="!streaming"
          @clear="chat.clearTodos()"
        />
      </section>

      <section v-if="queue.length" class="overflow-hidden rounded-xl border bg-background-100">
        <ul
          class="m-0 p-0 max-h-40 flex list-none flex-col overflow-y-auto overscroll-contain scrollbar-gutter-stable"
        >
          <li
            v-for="item in queue"
            :key="item.id"
            class="flex min-h-10 items-center gap-2 ps-2.5 pe-2 py-2 text-sm not-first:border-t"
          >
            <ITablerMessage2Pause class="size-em shrink-0 text-foreground-secondary" />

            <span class="min-w-0 flex-1 truncate">
              {{ item.display || item.text || $t('chat.imageCount', { count: item.imageCount }) }}
            </span>

            <div class="flex shrink-0 items-center gap-0.5">
              <PButton
                icon-only
                size="xxs"
                variant="ghost"
                class="text-foreground-secondary"
                :title="$t('chat.queueSendNow')"
                @click="chat.sendQueuedNow(item.id)"
              >
                <ITablerSend />
              </PButton>

              <PButton
                icon-only
                size="xxs"
                variant="ghost"
                class="text-foreground-secondary"
                :title="$t('chat.queueEdit')"
                @click="chat.editQueued(item.id)"
              >
                <ITablerPencil />
              </PButton>

              <PButton
                icon-only
                size="xxs"
                variant="ghost"
                class="text-foreground-secondary"
                :title="$t('chat.queueRemove')"
                @click="chat.removeQueued(item.id)"
              >
                <ITablerX />
              </PButton>
            </div>
          </li>
        </ul>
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
