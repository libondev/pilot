<script setup lang="ts">
import type { ChatNestedCall, ChatToolPart } from '../../../shared/chat/chat.js'
import PCodeBlock from 'pxd/components/code-block'
import PToolCall from 'pxd/components/tool-call'
import { isNil } from 'pxd/utils/is'
import { computed } from 'vue'
import { delegateName } from '../../../shared/tools/delegate.js'
import { useToolLabel } from '../../composables/use-tool-label.js'
import { formattedJsonOf } from '../../settings/json-text.js'
import ChatMarkdown from './ChatMarkdown.vue'
import { parseToolInput, toolStatus } from './part-rules.js'

/** A tool whose work is its nested calls: codemode's script, or a delegated agent task. */

const props = defineProps<{
  part: ChatToolPart
  streaming?: boolean
}>()

const { t } = useI18n()

const toolLabel = useToolLabel()

const parsedInput = computed(() => parseToolInput(props.part.input))

const heading = computed(() => {
  const base = toolLabel(props.part.name)

  if (props.part.name !== delegateName) {
    return base
  }

  const input = parsedInput.value
  const title = typeof input?.title === 'string' ? input.title.trim() : ''
  const agent = typeof input?.agent === 'string' ? input.agent.trim() : ''
  const target = title || (agent ? `@${agent}` : '')

  return target ? `${base}: ${target}` : base
})

const inputOf = computed(() => {
  const parsed = parsedInput.value

  if (parsed) {
    if ('code' in parsed) {
      const { code } = parsed as { code?: unknown }

      if (typeof code === 'string') {
        return { text: code, language: 'js' }
      }
    }

    if ('prompt' in parsed) {
      const { prompt } = parsed as { prompt?: unknown }

      if (typeof prompt === 'string') {
        return { text: prompt, language: 'markdown' }
      }
    }
  }

  return { text: props.part.input, language: '' }
})

const formatCodeOutput = (output: string) => {
  const formatted = formattedJsonOf(output)

  return formatted !== undefined
    ? { text: formatted, language: 'json' }
    : { text: output, language: undefined }
}

const outputOf = computed(() =>
  props.part.name === delegateName
    ? { text: props.part.output ?? '', language: '' }
    : formatCodeOutput(props.part.output ?? ''),
)

const statusOf = (call: ChatNestedCall) => t(`chat.nested.status.${call.status}`)

const durationOf = (call: ChatNestedCall) => {
  if (isNil(call.durationMs)) {
    return ''
  }

  return call.durationMs < 1000 ? `${call.durationMs}ms` : `${(call.durationMs / 1000).toFixed(1)}s`
}

const detailOf = (call: ChatNestedCall) => {
  if (call.subject) {
    for (const key of ['path', 'command', 'url'] as const) {
      const value = call.subject[key]

      if (typeof value === 'string' && value.trim()) {
        return value
      }
    }
  }

  return call.args
}
</script>

<template>
  <PToolCall
    variant="simple"
    :heading="heading"
    :status="toolStatus(part, streaming)"
    :expand="false"
  >
    <template #input>
      <PCodeBlock :content="inputOf.text" :language="inputOf.language" copy-btn="hover" />
    </template>

    <template #output>
      <div class="flex flex-col gap-1 p-3 border rounded-lg bg-background-100 empty:hidden">
        <div
          v-if="part.calls?.length"
          role="list"
          :aria-label="t('chat.nested.calls', { count: part.calls.length })"
          class="flex max-h-48 flex-col gap-1 overflow-y-auto pe-1"
        >
          <div
            v-for="call in part.calls"
            :key="call.id"
            role="listitem"
            class="flex min-w-0 items-baseline gap-2 text-xs"
          >
            <span class="shrink-0 text-foreground">{{ toolLabel(call.name) }}</span>
            <span class="shrink-0 text-foreground-secondary">{{ statusOf(call) }}</span>
            <span v-if="durationOf(call)" class="shrink-0 text-foreground-secondary">
              {{ durationOf(call) }}
            </span>
            <span class="min-w-0 truncate font-mono text-foreground-secondary">{{
              detailOf(call)
            }}</span>
          </div>
        </div>

        <ChatMarkdown
          v-if="part.name === delegateName && outputOf.text"
          :value="outputOf.text"
          compact
        />
        <PCodeBlock
          v-else-if="outputOf.text"
          :content="outputOf.text"
          :language="outputOf.language"
          copy-btn="hidden"
        />
      </div>
    </template>
  </PToolCall>
</template>
