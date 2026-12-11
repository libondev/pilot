<script setup lang="ts">
import type { BrowserPanelState, BrowserTabState } from '../../../shared/ipc/ipc-api.js'
import { browserPartition } from '../../../shared/ipc/ipc-api.js'
import { electronApi } from '../../ipc/electron-api.js'

// The browser's own toolbar; each page lives in a sandboxed <webview> guest so Chromium composites
// it inside the DOM's z-order beneath dropdowns, modals and popovers.

const props = defineProps<{
  active: boolean
  visible: boolean
  tab: string
}>()

type WebviewNode = HTMLElement & { getWebContentsId: () => number }

const { t } = useI18n()
const api = electronApi?.browser

const state = ref<BrowserPanelState>({ active: null, tabs: [], canShare: false })
const address = ref('')
const typing = ref(false)

let stopWatching: (() => void) | undefined
const attached = new WeakMap<WebviewNode, string>()

const current = computed<BrowserTabState | undefined>(() =>
  state.value.tabs.find((tab) => tab.tab === state.value.active),
)

const apply = (next: BrowserPanelState | undefined) => {
  if (!next) {
    return
  }

  state.value = next

  if (!typing.value) {
    address.value = current.value?.url ?? ''
  }
}

const attachGuest = (tabId: string, event: Event) => {
  const node = event.currentTarget as WebviewNode | null

  if (!node || attached.get(node) === tabId) {
    return
  }

  try {
    const wcId = node.getWebContentsId()

    if (typeof wcId === 'number' && wcId > 0) {
      attached.set(node, tabId)
      api?.attach(tabId, wcId)
    }
  } catch {
    // Guest is not attached yet; `dom-ready` retries once it is.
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

const isShown = (tabId: string) => props.visible && tabId === state.value.active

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

watch(
  () => props.visible,
  (next) => {
    api?.setVisible(next)
  },
  { immediate: true },
)

watch(
  () => props.tab,
  (next) => {
    if (next) {
      void select(next)
    }
  },
)

onMounted(async () => {
  stopWatching = api?.onState((next) => apply(next))
  apply(await api?.current())

  if (props.tab) {
    await select(props.tab)
  }
})

onBeforeUnmount(() => {
  stopWatching?.()
  api?.setVisible(false)
})
</script>

<template>
  <div :class="active ? 'min-h-0 flex-1 flex flex-col' : 'h-0 overflow-hidden'">
    <div v-show="active" class="h-10 shrink-0 flex items-center gap-1 px-2 border-b">
      <PButton
        icon-only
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
        icon-only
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
        icon-only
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

      <PToggleButton
        icon-only
        size="xs"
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
      v-show="active"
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
          class="h-full px-1 ms-1 rounded-e-md outline-none self-focus-ring hover:bg-background-hover"
          :aria-label="$t('rightPanel.closeTab')"
          :title="$t('rightPanel.closeTab')"
          @click.stop="close(tab.tab)"
        >
          <ITablerX class="size-3" />
        </button>
      </div>
    </div>

    <div class="relative flex-1 min-h-0">
      <webview
        v-for="tab in state.tabs"
        :key="tab.tab"
        src="about:blank"
        allowpopups
        :partition="browserPartition"
        webpreferences="sandbox=yes,contextIsolation=yes,nodeIntegration=no,backgroundThrottling=no"
        :tabindex="isShown(tab.tab) ? undefined : -1"
        :inert="!isShown(tab.tab)"
        :class="
          isShown(tab.tab)
            ? 'flex size-full visible'
            : 'fixed left-0 top-0 flex w-[1024px] h-[760px] visible -z-10 opacity-[0.001] pointer-events-none'
        "
        @did-attach="attachGuest(tab.tab, $event)"
        @dom-ready="attachGuest(tab.tab, $event)"
      />
    </div>
  </div>
</template>
