<script setup lang="ts">
import type { ChatAnswers, ChatLimitDecision } from '../../../shared/chat/chat.js'
import { computed, ref } from 'vue'
import { useChatSessionContext } from '../../contexts/chat-session.js'

/**
 * The blocks a running conversation puts above the composer: the plan it is following, the question
 * it is blocked on, and the prompt that asks whether to go past its tool budget. Both answers are
 * one-shot — the run is waiting on them, so a second click is dropped here instead of racing the
 * first one into the main process.
 */
const { t } = useI18n()
const chat = useChatSessionContext()
const { todos, questionnaire, pause } = chat

// A plan with nothing left in it is chrome above the composer. The panel is hidden rather than
// cleared: the record stays in the conversation and in the database, and the next todoList call
// brings it back. An empty list is finished too, which is what removes a cleared plan.
const planFinished = computed(() =>
  todos.value.every((todo) => todo.status === 'completed' || todo.status === 'canceled'),
)

const answering = ref(false)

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

const limitAnswering = ref(false)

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
  <section
    v-if="todos.length && !planFinished"
    class="shrink-0 px-2"
    role="region"
    :aria-label="t('chat.todos.title')"
  >
    <PTodoList readonly :options="todos" :title="t('chat.todos.title')" />
  </section>

  <section
    v-if="questionnaire"
    class="shrink-0 px-2"
    role="region"
    :aria-label="t('chat.questionnaire.title')"
  >
    <PQuestionnaire :data="questionnaire.questions" @submit="answer" />
  </section>

  <PModal
    :model-value="Boolean(pause)"
    :title="t('chat.pause.title')"
    :subtitle="t('chat.pause.extensions', { left: pause?.extensionsLeft })"
    :closeable="false"
    :close-on-press-escape="false"
    :close-on-click-overlay="false"
    width="420px"
  >
    <div v-if="pause" class="text-sm">
      {{
        t(pause.reason === 'calls' ? 'chat.pause.calls' : 'chat.pause.rounds', {
          used: pause.used,
          limit: pause.limit,
        })
      }}
    </div>

    <template #footer>
      <PButton class="text-red-900" :disabled="limitAnswering" @click="answerLimit('stop')">
        {{ t('chat.pause.stop') }}
      </PButton>

      <PButton variant="primary" :disabled="limitAnswering" @click="answerLimit('continue')">
        {{ t('chat.pause.continue') }}
      </PButton>
    </template>
  </PModal>
</template>
