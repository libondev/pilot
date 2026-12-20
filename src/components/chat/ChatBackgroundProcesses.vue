<script setup lang="ts">
import type {
  ChatBackgroundChange,
  ChatBackgroundProcess,
} from '../../../shared/background/process.js'
import { computed, onUnmounted, reactive, shallowRef, watch } from 'vue'
import ITablerChevronDown from '~icons/tabler/chevron-down'
import ITablerPlayerStopFilled from '~icons/tabler/player-stop-filled'
import ITablerTerminal2 from '~icons/tabler/terminal-2'
import { useConnectionDisplay } from '../../composables/use-connection-display.js'
import { usePanesContext } from '../../contexts/panes.js'
import { electronApi } from '../../ipc/electron-api.js'

const props = defineProps<{ sessionId?: string }>()

const { t } = useI18n()
const { environmentText } = useConnectionDisplay()
const { panel, browser } = usePanesContext()
const processes = shallowRef<ChatBackgroundProcess[]>([])
const running = computed(() => processes.value.filter((process) => process.status === 'running'))
const collapsed = shallowRef(false)
const stopping = reactive(new Set<string>())
const failure = shallowRef('')

const load = async (id: string) => {
  try {
    const list = await electronApi?.background.list(id)

    if (list && props.sessionId === id) {
      processes.value = list
    }
  } catch {
    // The panel is presentational; a failed list leaves the last known state rather than an alert
  }
}

watch(
  () => props.sessionId,
  (id) => {
    collapsed.value = false
    processes.value = []
    if (id) {
      void load(id)
    }
  },
  { immediate: true },
)

// A process started while the panel sits collapsed should reveal itself again
watch(
  () => running.value.length,
  (count, previous) => {
    if (count > 0 && previous === 0) {
      collapsed.value = false
    }
  },
)

const stopListening = electronApi?.background.onChange((change: ChatBackgroundChange) => {
  if (change.sessionId === props.sessionId) {
    processes.value = change.processes
  }
})
onUnmounted(() => stopListening?.())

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
</script>

<template>
  <section
    v-if="running.length"
    role="region"
    :aria-label="t('chat.background.title')"
    class="mx-2 overflow-hidden rounded-lg border bg-background-100"
  >
    <button
      type="button"
      class="flex w-full cursor-pointer items-center gap-1.5 ps-1.5 pe-3.5 py-1.5 text-start text-xs text-foreground-secondary"
      :class="collapsed ? '' : 'border-b'"
      :aria-expanded="!collapsed"
      @click="collapsed = !collapsed"
    >
      <ITablerTerminal2 class="size-4 shrink-0" />
      <span class="font-medium">{{ t('chat.background.title') }}</span>
      <span class="tabular-nums">{{ running.length }}</span>
      <ITablerChevronDown
        class="ms-auto size-3.5 shrink-0"
        :class="collapsed ? '-rotate-90' : ''"
      />
    </button>

    <ul v-if="!collapsed" class="m-0 list-none p-0">
      <li v-for="process in running" :key="process.id" class="not-first:border-t">
        <div class="flex min-h-8 flex-col gap-0.5 px-2 py-1 text-sm">
          <div class="flex items-center gap-2">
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
              class="text-red-900"
              :loading="stopping.has(process.id)"
              :disabled="stopping.has(process.id)"
              :title="t('chat.background.stop')"
              :aria-label="t('chat.background.stop')"
              @click="stop(process)"
            >
              <ITablerPlayerStopFilled class="size-4" />
            </PButton>
          </div>

          <div
            v-if="process.environment"
            class="flex min-w-0 items-center gap-1.5 ps-4 text-[11px] text-foreground-secondary"
          >
            <PTag size="sm" variant="blue-subtle">{{ environmentText(process.environment) }}</PTag>
            <span class="min-w-0 truncate font-mono" :title="process.cwd">{{ process.cwd }}</span>
          </div>
        </div>
      </li>
    </ul>

    <p v-if="failure" class="m-0 border-t px-2.5 py-1 text-xs text-red-700">{{ failure }}</p>
  </section>
</template>
