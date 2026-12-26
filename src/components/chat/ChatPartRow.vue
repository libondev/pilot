<script setup lang="ts">
import type {
  ChatApprovalDecision,
  ChatPart,
  ChatToolEnvironment,
  ChatToolPart,
} from '../../../shared/chat/chat.js'
import PCodeBlock from 'pxd/components/code-block'
import { computed, shallowRef } from 'vue'
import ITablerBrain from '~icons/tabler/brain'
import { codemodeName } from '../../../shared/tools/codemode.js'
import { pictureToolOf } from '../../../shared/tools/generate-image.js'
import { workerName } from '../../../shared/tools/worker.js'
import { sessionById } from '../../composables/chat/state.js'
import { useToolLabel } from '../../composables/use-tool-label.js'
import { useChatTranscript } from '../../contexts/chat-transcript.js'
import ChatGeneratedImage from './ChatGeneratedImage.vue'
import ChatMarkdown from './ChatMarkdown.vue'
import ChatNestedCalls from './ChatNestedCalls.vue'
import { heldForApproval, skillNameOf, toolStatus } from './part-rules.js'

const props = defineProps<{
  part: ChatPart
  messageId: string
  streaming?: boolean
  live?: boolean
}>()

type NoticePart = Extract<ChatPart, { type: 'notice' }>

const { t } = useI18n()

const transcript = useChatTranscript()

const toolLabel = useToolLabel()

const openChildSession = (part: ChatToolPart) => {
  if (!part.childSessionId) {
    return
  }

  transcript.openSubagent(part.childSessionId, headingOf(part))
}

const thinkingTitle = computed(() => (props.live ? t('chat.thinking') : t('chat.thought')))

const sessionTitleOf = (part: ChatToolPart): string | undefined => {
  if (part.name !== 'read_session') {
    return undefined
  }

  try {
    const parsed: unknown = JSON.parse(part.input)

    if (parsed && typeof parsed === 'object' && 'sessionId' in parsed) {
      const id = (parsed as { sessionId?: unknown }).sessionId

      if (typeof id === 'string') {
        return sessionById.value.get(id)?.title || undefined
      }
    }
  } catch {
    return undefined
  }

  return undefined
}

/** A skill is named by what it is, not by the file the read tool happened to open. */
const headingOf = (part: ChatPart) => {
  if (part.type !== 'tool') {
    return ''
  }

  const skill = skillNameOf(part)

  if (skill) {
    return t('chat.skillCall', { name: skill })
  }

  const sessionTitle = sessionTitleOf(part)

  if (sessionTitle) {
    return t('chat.sessionCall', { title: sessionTitle })
  }

  return toolLabel(part.name)
}

const toolEnvironment = computed(() =>
  props.part.type === 'tool' ? props.part.environment : undefined,
)

const environmentNameOf = (environment: ChatToolEnvironment): string => {
  switch (environment.kind) {
    case 'wsl':
      return environment.distro
    case 'ssh':
      return environment.hostLabel
    case 'codespace':
      return environment.name
    default:
      return ''
  }
}

const remoteEnvironmentName = computed(() => {
  const environment = toolEnvironment.value
  return environment ? environmentNameOf(environment) : ''
})

const toolHeading = computed(() => {
  const heading = headingOf(props.part)
  return remoteEnvironmentName.value ? `${heading} · ${remoteEnvironmentName.value}` : heading
})

/** A bash card shows its command line instead of the raw JSON arguments. */
const commandOf = (part: ChatToolPart) => {
  try {
    const parsed: unknown = JSON.parse(part.input)

    if (parsed && typeof parsed === 'object' && 'command' in parsed) {
      const command = (parsed as { command?: unknown }).command

      if (typeof command === 'string') {
        return command
      }
    }
  } catch {
    // Not JSON; show the stored text as it is
  }

  return part.input
}

const toolCommand = computed(() => (props.part.type === 'tool' ? commandOf(props.part) : ''))

const toolInput = computed(() => {
  if (props.part.type !== 'tool') {
    return ''
  }

  return props.part.name === 'bash' ? `$ ${toolCommand.value}` : props.part.input
})

const toolInputLanguage = computed(() =>
  props.part.type === 'tool' && props.part.name === 'bash' ? 'bash' : undefined,
)

/** The ask the run is holding, or one restored after a restart; the card renders in the part it names. */
const approval = computed(() => {
  const pending = transcript.approval.value

  return pending && (props.streaming || pending.restored === true) ? pending : undefined
})

/** This row is the card, not the call: the answer arrives before the call has an output. */
const pendingApproval = computed(() => heldForApproval(props.part, approval.value, props.streaming))

const approvalTitle = computed(() => {
  const title = approval.value?.via
    ? t('chat.approval.nestedTitle', {
        tool: toolLabel(approval.value.tool),
        via: toolLabel(approval.value.via),
      })
    : t('chat.approval.title')

  return remoteEnvironmentName.value ? `${title} · ${remoteEnvironmentName.value}` : title
})

const noticeText = (part: NoticePart) => {
  if (part.code !== 'hookMessage') {
    return t(`chat.notice.${part.code}`, { count: part.count })
  }

  return part.translation ? t(part.translation.key, part.translation.params ?? {}) : part.message
}

// A second click is dropped here instead of racing the answer the first one is still sending
const answering = shallowRef(false)

const answer = (decision: ChatApprovalDecision, remember: boolean) => {
  const pending = approval.value

  if (!pending || answering.value) {
    return
  }

  answering.value = true

  void transcript.answerApproval(pending.requestId, decision, remember).finally(() => {
    answering.value = false
  })
}

// A dismissed card (Escape) is a refusal: the run must not be left waiting on a closed card
const onDecide = (result: { status: string; remember?: boolean }) => {
  if (result.status === 'approved') {
    answer('approved', result.remember === true)
  } else if (result.status === 'rejected' || result.status === 'dismissed') {
    answer('rejected', false)
  }
}
</script>

<template>
  <p
    v-if="part.type === 'thinking' && part.redacted"
    class="flex items-center gap-2 text-sm text-foreground-secondary"
  >
    <ITablerBrain aria-hidden="true" class="size-em shrink-0" />
    <span>{{ t('chat.thoughtRedacted') }}</span>
  </p>

  <PReasoning
    v-else-if="part.type === 'thinking'"
    variant="simple"
    shimmer-variant="tonic"
    :heading="thinkingTitle"
    :expand="false"
    :streaming="live"
  >
    <ChatMarkdown :value="part.text" :streaming="live" compact />
  </PReasoning>

  <PApprovalCard
    v-else-if="pendingApproval"
    :aria-label="approvalTitle"
    :heading="approvalTitle"
    :description="t(`chat.approval.reasons.${approval!.reason}`)"
    :variant="approval!.reason === 'dangerous' ? 'error' : 'warning'"
    :loading="answering"
    :rememberable="approval!.rememberable"
    :remember-label="t('chat.approval.always')"
    :data-agent-confirm="t('chat.approval.confirm')"
    @decide="onDecide"
  >
    <PCodeBlock
      :content="approval!.command.join('\n')"
      language="bash"
      copy-btn="hidden"
      size="sm"
      wrap
    />
  </PApprovalCard>

  <template v-else-if="part.type === 'tool'">
    <ChatGeneratedImage
      v-if="pictureToolOf(part.name)?.answer"
      :part="part"
      :message-id="messageId"
      :streaming="streaming"
    />

    <ChatNestedCalls
      v-else-if="part.name === codemodeName || part.name === workerName"
      :part="part"
      :streaming="streaming"
    />

    <PToolCall
      v-else
      variant="simple"
      :heading="toolHeading"
      :status="toolStatus(part, streaming)"
      :input="toolInput"
      :input-language="toolInputLanguage"
      :output="part.output"
      :expand="false"
    >
      <template v-if="part.childSessionId" #output>
        <PButton size="xxs" variant="ghost" class="ms-auto px-1.5" @click="openChildSession(part)">
          {{ t('chat.subagents.open') }}
        </PButton>

        <div class="border p-3 rounded-lg">
          <ChatMarkdown v-if="part.output" :value="part.output" compact />
        </div>
      </template>
    </PToolCall>
  </template>

  <p v-else-if="part.type === 'notice'" class="text-sm text-foreground-secondary">
    {{ noticeText(part) }}
  </p>

  <ChatMarkdown
    v-else-if="part.type === 'text'"
    :value="part.displayText ?? part.text"
    :streaming="live"
    searchable
  />
</template>
