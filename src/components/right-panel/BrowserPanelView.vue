<script setup lang="ts">
import type {
  BrowserBounds,
  BrowserPanelState,
  BrowserTabState,
} from '../../../shared/ipc/ipc-api.js'
import type { PanelTarget } from '../../composables/layout/use-right-panel.js'
import { electronApi } from '../../ipc/electron-api.js'

// The browser's own toolbar; the page itself is a native view main puts in the box this component
// leaves for it. The box is measured, so the view lines up with the panel at any zoom.

const props = defineProps<{ target: PanelTarget }>()

const { t } = useI18n()
const api = electronApi?.browser

const state = ref<BrowserPanelState>({ active: null, tabs: [], canShare: false })
const address = ref('')
const typing = ref(false)
const frame = ref<HTMLElement>()

let stopWatching: (() => void) | undefined
let stopObservers: (() => void) | undefined
let ticker: number | undefined

const current = computed<BrowserTabState | undefined>(() =>
  state.value.tabs.find((tab) => tab.tab === state.value.active),
)

const tabId = computed(() => (props.target.kind === 'browser' ? props.target.tab : ''))

// Something is drawn over the panel, so the native page has to come off the window
const covered = ref(false)

const apply = (next: BrowserPanelState | undefined) => {
  if (!next) {
    return
  }

  state.value = next

  if (!typing.value) {
    address.value = current.value?.url ?? ''
  }
}

const report = () => {
  const rect = frame.value?.getBoundingClientRect()

  api?.setBounds(
    !covered.value && rect && rect.width > 0 && rect.height > 0
      ? ({
          x: Math.round(rect.left),
          y: Math.round(rect.top),
          width: Math.round(rect.width),
          height: Math.round(rect.height),
        } satisfies BrowserBounds)
      : null,
  )
}

// A native view always paints above the page, so an overlay cannot cover it. Sampling the panel's
// own points tells whether something is on top; the view comes off while it is, and goes back when
// the overlay closes. The page keeps running either way.
const checkCover = () => {
  const element = frame.value

  if (!element) {
    return
  }

  const rect = element.getBoundingClientRect()

  if (rect.width < 2 || rect.height < 2) {
    return
  }

  const points: [number, number][] = [
    [rect.left + rect.width / 2, rect.top + rect.height / 2],
    [rect.left + 8, rect.top + 8],
    [rect.right - 8, rect.top + 8],
    [rect.left + 8, rect.bottom - 8],
    [rect.right - 8, rect.bottom - 8],
  ]

  const above = points.filter(([x, y]) => {
    const hit = document.elementFromPoint(x, y)

    return !hit || (hit !== element && !element.contains(hit))
  }).length

  const next = above >= 3

  if (next !== covered.value) {
    covered.value = next
    report()
  }
}

const go = async () => {
  if (!address.value.trim()) {
    return
  }

  typing.value = false
  apply(await api?.go(address.value))
}

const back = async () => apply(await api?.back())
const forward = async () => apply(await api?.forward())
const reload = async () => apply(await api?.reload())
const stop = async () => {
  await api?.stop()
}

const select = async (tab: string) => apply(await api?.select(tab))
const close = async (tab: string) => apply(await api?.close(tab))
const share = async (tab: string) => apply(await api?.share(tab))

// The button is a toggle, so its label says what pressing it does — and why it is off
const shareLabel = computed(() => {
  if (current.value?.shared) {
    return t('browser.unshare')
  }

  return state.value.canShare ? t('browser.share') : t('browser.shareNeedsChat')
})

function onEscKeydown() {
  address.value = current.value?.url ?? ''
  typing.value = false
}

// PInput reports every key on one event, so the two the address bar acts on are told apart here
function onKeydown(event: KeyboardEvent) {
  if (event.key === 'Enter') {
    event.preventDefault()
    void go()

    return
  }

  if (event.key === 'Escape') {
    event.preventDefault()
    onEscKeydown()
  }
}

watch(tabId, (next) => {
  if (next) {
    void select(next)
  }
})

onMounted(async () => {
  apply(await api?.current())

  if (tabId.value) {
    await select(tabId.value)
  }

  stopWatching = api?.onState((next) => apply(next))

  if (frame.value) {
    const observer = new ResizeObserver(() => {
      checkCover()
      report()
    })

    observer.observe(frame.value)
    stopObservers = () => observer.disconnect()
  }

  // Overlays come and go without resizing anything, so the covering check runs on its own
  ticker = window.setInterval(checkCover, 200)

  checkCover()
  report()
})

onBeforeUnmount(() => {
  stopWatching?.()
  stopObservers?.()

  if (ticker !== undefined) {
    window.clearInterval(ticker)
  }

  api?.setBounds(null)
})
</script>

<template>
  <div class="size-full flex flex-col">
    <div class="h-10 shrink-0 flex items-center gap-1 px-2 border-b">
      <PButton
        icon
        variant="ghost"
        size="xs"
        :disabled="!current?.canGoBack"
        :aria-label="t('browser.back')"
        :title="t('browser.back')"
        @click="back"
      >
        <ITablerArrowLeft />
      </PButton>

      <PButton
        icon
        variant="ghost"
        size="xs"
        :disabled="!current?.canGoForward"
        :aria-label="t('browser.forward')"
        :title="t('browser.forward')"
        @click="forward"
      >
        <ITablerArrowRight />
      </PButton>

      <PButton
        icon
        variant="ghost"
        size="xs"
        :disabled="!current?.url"
        :aria-label="current?.loading ? t('browser.stop') : t('browser.reload')"
        :title="current?.loading ? t('browser.stop') : t('browser.reload')"
        @click="current?.loading ? stop() : reload()"
      >
        <ITablerX v-if="current?.loading" />
        <ITablerReload v-else />
      </PButton>

      <PInput
        v-model="address"
        size="xs"
        class="flex-1 min-w-0"
        :placeholder="t('browser.address')"
        :input-attrs="{
          'aria-label': t('browser.address'),
          spellcheck: 'false',
          autocomplete: 'off',
        }"
        :clear-on-press-escape="false"
        select-on-focus
        @focus="typing = true"
        @blur="typing = false"
        @keydown="onKeydown"
      />

      <!-- A toggle: the page is either the conversation's business or the user's own -->
      <PToggleButton
        icon
        size="sm"
        :model-value="current?.shared"
        variant="ghost"
        :disabled="!current || (!current.shared && !state.canShare)"
        :aria-label="shareLabel"
        :title="shareLabel"
        @change="current && share(current.tab)"
      >
        <ITablerShareOff v-if="current?.shared" />
        <ITablerShare v-else />
      </PToggleButton>
    </div>

    <div
      v-if="state.tabs.length"
      class="h-8 shrink-0 flex items-center gap-1 px-2 border-b overflow-x-auto scrollbar-none"
    >
      <div
        v-for="tab in state.tabs"
        :key="tab.tab"
        class="shrink-0 h-6 rounded-md border flex items-center text-xs max-w-48"
        :class="
          tab.tab === state.active
            ? 'bg-background-100 text-foreground'
            : 'border-transparent text-foreground-secondary hover:bg-background-200'
        "
      >
        <button
          type="button"
          class="min-w-0 h-full ps-2 flex items-center gap-1 truncate"
          :title="tab.title || tab.url"
          @click="select(tab.tab)"
        >
          <ITablerUsers v-if="tab.shared" class="size-3 shrink-0" />
          <span class="truncate">{{ tab.title || tab.url || tab.tab }}</span>
        </button>

        <button
          type="button"
          class="h-full px-1 rounded-e-md outline-none self-focus-ring hover:bg-background-hover"
          :aria-label="$t('rightPanel.closeTab')"
          :title="$t('rightPanel.closeTab')"
          @click.stop="close(tab.tab)"
        >
          <ITablerX class="size-3" />
        </button>
      </div>
    </div>

    <!-- The page is a native view main places in this box, so nothing is rendered here. -->
    <div ref="frame" class="flex-1 min-h-0" />
  </div>
</template>
