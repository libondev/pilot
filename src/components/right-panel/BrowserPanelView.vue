<script setup lang="ts">
import type { BrowserTabState } from '../../../shared/ipc/ipc-api.js'
import { browserPartition } from '../../../shared/ipc/ipc-api.js'
import { usePanesContext } from '../../contexts/panes.js'

// The browser's own toolbar; each page lives in a sandboxed <webview> guest so Chromium composites
// it inside the DOM's z-order beneath dropdowns, modals and popovers.

const props = defineProps<{
  active: boolean
  visible: boolean
  tab: string
}>()

type WebviewNode = HTMLElement & { getWebContentsId: () => number }

const { t } = useI18n()
const { browser } = usePanesContext()

const state = browser.state
const address = shallowRef('')
const typing = shallowRef(false)

const attached = new WeakMap<WebviewNode, string>()

const current = computed<BrowserTabState | undefined>(() =>
  state.value.tabs.find((tab) => tab.tab === props.tab),
)

watch(
  state,
  () => {
    if (!typing.value) {
      address.value = current.value?.url ?? ''
    }
  },
  { immediate: true },
)

const attachGuest = (tabId: string, event: Event) => {
  const node = event.currentTarget as WebviewNode | null

  if (!node || attached.get(node) === tabId) {
    return
  }

  try {
    const wcId = node.getWebContentsId()

    if (typeof wcId === 'number' && wcId > 0) {
      attached.set(node, tabId)
      browser.attach(tabId, wcId)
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
  await browser.go(address.value)
}

const back = () => browser.back()
const forward = () => browser.forward()
const reload = () => browser.reload()
const stop = () => browser.stop()
const select = (tab: string) => browser.select(tab)
const share = (tab: string) => browser.share(tab)

const isShown = (tabId: string) => props.visible && tabId === props.tab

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
  (next, previous) => {
    if (previous === undefined && !next && state.value.tabs.length === 0) {
      return
    }

    browser.setVisible(next)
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
  if (props.tab) {
    await select(props.tab)
  }
})

onBeforeUnmount(() => {
  browser.setVisible(false)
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

      <PInput
        v-model="address"
        size="xs"
        class="flex-1 min-w-0 ps-0.75"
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
        :class="[
          isShown(tab.tab)
            ? 'flex size-full visible'
            : 'fixed start-0 top-0 flex w-[1024px] h-[760px] visible -z-10 opacity-[0.001] pointer-events-none',
          'bg-background-100',
        ]"
        @did-attach="attachGuest(tab.tab, $event)"
        @dom-ready="attachGuest(tab.tab, $event)"
      />
    </div>
  </div>
</template>
