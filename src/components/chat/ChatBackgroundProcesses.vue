<script setup lang="ts">
import type {
  ChatBackgroundChange,
  ChatBackgroundProcess,
} from '../../../shared/background/process.js'
import { computed, onUnmounted, reactive, shallowRef, watch } from 'vue'
import ITablerPlayerStopFilled from '~icons/tabler/player-stop-filled'
import ITablerTerminal2 from '~icons/tabler/terminal-2'
import { usePanesContext } from '../../contexts/panes.js'
import { electronApi } from '../../ipc/electron-api.js'

const props = withDefaults(defineProps<{ sessionId?: string; expand?: boolean }>(), {
  expand: true,
})
const emits = defineEmits<{ 'update:expand': [open: boolean]; 'update:running': [count: number] }>()

const { t } = useI18n()
const { panel, browser } = usePanesContext()
const processes = shallowRef<ChatBackgroundProcess[]>([])
const running = computed(() => processes.value.filter((process) => process.status === 'running'))
const stopping = reactive(new Set<string>())
const failure = shallowRef('')

const load = async (id: string) => {
  try {
    const list = await electronApi?.background.list(id)

    if (list && props.sessionId === id) {
      processes.value = list
    }
  } catch {}
}

watch(
  () => props.sessionId,
  (id) => {
    processes.value = []

    if (id) {
      void load(id)
    }
  },
  { immediate: true },
)

const stopListening = electronApi?.background.onChange((change: ChatBackgroundChange) => {
  if (change.sessionId === props.sessionId) {
    processes.value = change.processes
  }
})
onUnmounted(() => stopListening?.())

watch(
  () => running.value.length,
  (count) => {
    emits('update:running', count)
  },
  { immediate: true },
)

const stop = async (process: ChatBackgroundProcess) => {
  if (stopping.has(process.id)) {
    return
  }

  failure.value = ''
  stopping.add(process.id)

  try {
    await electronApi?.background.stop(process.id)
  } catch (error) {
    failure.value = t('chat.background.stopFailed', {
      message: error instanceof Error ? error.message : String(error),
    })
  } finally {
    stopping.delete(process.id)
  }
}

/** The page belongs to the panel, not to the conversation: a page the agent is on keeps its place. */
const openUrl = async (event: MouseEvent, url: string) => {
  event.preventDefault()
  const state = await browser.go(url, { own: true })

  if (state?.active) {
    panel.open({ kind: 'browser', tab: state.active })
  }
}

const onExpandChange = (open: boolean) => {
  emits('update:expand', open)
}
</script>

<template>
  <PDisclosure
    v-if="running.length"
    :aria-label="t('chat.background.title')"
    :expand="props.expand"
    content-class="p-0"
    @update:expand="onExpandChange"
  >
    <template #header>
      <ITablerTerminal2 class="size-em shrink-0 -mbs-0.5" />
      <span class="font-medium">{{ t('chat.background.title') }}</span>
      <span class="tabular-nums text-xs -mbs-px font-medium -ms-0.5"> · {{ running.length }} </span>
    </template>

    <template #default="{ contentClass }">
      <ul class="m-0 list-none" :class="contentClass">
        <li v-for="process in running" :key="process.id" class="not-first:border-t">
          <div class="flex min-h-8 items-center gap-2 ps-3 pe-2 py-1.5 text-sm">
            <span class="size-2 shrink-0 rounded-full bg-green-700" />
            <code class="min-w-0 flex-1 truncate font-mono text-xs" :title="process.command">
              {{ process.command }}
            </code>
            <a
              v-if="process.url"
              :href="process.url"
              class="shrink-0 text-xs text-primary hover:underline"
              :title="process.url"
              @click="openUrl($event, process.url)"
            >
              {{ process.url.replace(/^https?:\/\//, '') }}
            </a>
            <PButton
              icon-only
              size="xxs"
              variant="ghost"
              class="text-red-900 bg-red-200 active:bg-red-500 hover:bg-red-400"
              :loading="stopping.has(process.id)"
              :disabled="stopping.has(process.id)"
              :title="t('chat.background.stop')"
              :aria-label="t('chat.background.stop')"
              @click="stop(process)"
            >
              <ITablerPlayerStopFilled class="size-em" />
            </PButton>
          </div>
        </li>
      </ul>

      <p v-if="failure" class="m-0 border-t px-2.5 py-1 text-xs text-red-700">{{ failure }}</p>
    </template>
  </PDisclosure>
</template>
