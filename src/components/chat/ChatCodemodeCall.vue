<script setup lang="ts">
import type { ChatNestedCall, ChatToolPart } from '../../../shared/chat/chat.js'
import PCodeBlock from 'pxd/components/code-block'
import PToolCall from 'pxd/components/tool-call'
import { computed } from 'vue'
import { toolStatus } from './part-rules.js'

/**
 * The row of the tool that runs a script. The script itself is the call's input, and what the reader
 * needs beside it is the list of calls it made: a script that touched twenty files should not look
 * like one silent step.
 */

const props = defineProps<{
  part: ChatToolPart
  streaming?: boolean
}>()

const { t } = useI18n()

/** `part.input` is the call's arguments as JSON; the code is the only field that matters here. */
const script = computed(() => {
  try {
    const parsed: unknown = JSON.parse(props.part.input)

    if (typeof parsed === 'object' && parsed !== null && 'code' in parsed) {
      const { code } = parsed as { code?: unknown }

      if (typeof code === 'string') {
        return code
      }
    }
  } catch {
    // A stored row that is not JSON is shown as it was written
  }

  return props.part.input
})

/** The slot replaces the block pxd used to render, and that block pretty-printed JSON. */
const outputOf = computed(() => {
  const output = props.part.output ?? ''

  try {
    return { text: JSON.stringify(JSON.parse(output), null, 2), language: 'json' }
  } catch {
    return { text: output, language: undefined }
  }
})

const statusOf = (call: ChatNestedCall) => t(`chat.codemode.status.${call.status}`)

const durationOf = (call: ChatNestedCall) => {
  if (call.durationMs === undefined) {
    return ''
  }

  return call.durationMs < 1000 ? `${call.durationMs}ms` : `${(call.durationMs / 1000).toFixed(1)}s`
}
</script>

<template>
  <PToolCall
    variant="simple"
    :title="part.name"
    :status="toolStatus(part, streaming)"
    :input="part.input"
    :output="part.output"
    :expand="false"
  >
    <template #input>
      <PCodeBlock :content="script" language="js" copy-btn="hover" />
    </template>

    <template #output>
      <div class="flex flex-col gap-1.5">
        <div
          v-if="part.calls?.length"
          role="list"
          :aria-label="t('chat.codemode.calls', { count: part.calls.length })"
          class="flex max-h-48 flex-col gap-1 overflow-y-auto pe-1"
        >
          <div
            v-for="call in part.calls"
            :key="call.id"
            role="listitem"
            class="flex min-w-0 items-baseline gap-2 text-xs"
          >
            <span class="shrink-0 font-mono text-foreground">{{ call.name }}</span>
            <span class="shrink-0 text-foreground-secondary">{{ statusOf(call) }}</span>
            <span v-if="durationOf(call)" class="shrink-0 text-foreground-secondary">
              {{ durationOf(call) }}
            </span>
            <span class="min-w-0 truncate font-mono text-foreground-secondary">{{
              call.args
            }}</span>
          </div>
        </div>

        <PCodeBlock
          v-if="outputOf.text"
          :content="outputOf.text"
          :language="outputOf.language"
          copy-btn="hidden"
        />
      </div>
    </template>
  </PToolCall>
</template>
