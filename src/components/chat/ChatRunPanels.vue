<script setup lang="ts">
import type { ChatAnswers, ChatLimitDecision } from '../../../shared/chat/chat.js'
import { computed, ref } from 'vue'
import { useChatSessionContext } from '../../contexts/chat-session.js'

const chat = useChatSessionContext()
const { todos, questionnaire, pause, streaming } = chat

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
    v-if="questionnaire"
    class="shrink-0 px-2"
    role="region"
    :aria-label="$t('chat.questionnaire.title')"
  >
    <PQuestionnaire
      :key="questionnaire.requestId"
      :data="questionnaire.questions"
      @submit="answer"
    />
  </section>

  <section
    v-if="todos.length && !planFinished"
    class="shrink-0 px-2"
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
