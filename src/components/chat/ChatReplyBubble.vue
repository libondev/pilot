<script setup lang="ts">
import type { ChatPart } from '../../../shared/chat/chat.js'
import PShimmerText from 'pxd/components/shimmer-text'
import { errorText } from '../../i18n/errors.js'
import ChatReply from './ChatReply.vue'

defineProps<{
  messageId: string
  parts?: readonly ChatPart[]
  streaming?: boolean
  stopped?: boolean
  error?: string
  interrupted?: boolean
  waiting?: string
}>()

const { t } = useI18n()
</script>

<template>
  <PBubble role="assistant" variant="ghost" class="pbe-1.5">
    <ChatReply v-if="parts?.length" :message-id="messageId" :parts="parts" :streaming="streaming" />

    <div v-else-if="streaming && waiting" class="h-5 flex items-center">
      <PShimmerText variant="tonic" :text="waiting" class="text-foreground-secondary text-sm" />
    </div>

    <div
      v-if="!streaming && stopped"
      class="h-5 flex items-center gap-2 text-sm text-foreground-secondary not-first:mbs-1"
    >
      <ITablerInfoCircle class="text-sm shrink-0" />
      <span class="min-w-0 truncate">{{ t('chat.stopped') }}</span>
    </div>
    <div
      v-else-if="!streaming && error"
      class="h-5 flex items-center gap-2 text-sm text-red-900 not-first:mbs-1"
    >
      <ITablerAlertTriangle class="text-sm shrink-0" />
      <span class="min-w-0 truncate">{{ errorText(error) }}</span>
    </div>
    <div
      v-else-if="!streaming && interrupted"
      class="h-5 flex items-center gap-2 text-sm text-amber-900 not-first:mbs-1"
    >
      <ITablerInfoOctagon class="text-sm shrink-0" />
      <span class="min-w-0 truncate">{{ t('chat.interrupted') }}</span>
    </div>

    <slot name="after" />

    <template v-if="$slots.footer" #footer>
      <slot name="footer" />
    </template>
  </PBubble>
</template>
