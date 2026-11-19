<script setup lang="ts">
import { useHotkey } from '@tanstack/vue-hotkeys'
import { computed, onBeforeUnmount, onMounted } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { titleBarHeight } from '../../../shared/ipc/ipc-api.js'
import { lastChat } from '../../composables/chat/state.js'
import { usePanesContext } from '../../contexts/panes.js'
import { modKey } from '../../i18n/shortcut.js'
import { electronApi } from '../../ipc/electron-api.js'

defineProps<{
  title: string
  hasSidebar: boolean
}>()

const route = useRoute()
const router = useRouter()

// The pane state is provided once in App and injected here: the header owns the toggles, and the
// layout that shows the columns reads the same instance.
const { sidebar, right, toggleSidebar, toggleRight } = usePanesContext()
const sidebarVisible = computed(() => !sidebar.collapsed.value)
const rightVisible = computed(() => !right.collapsed.value)

const routeId = computed(() => {
  const id = (route.params as Record<string, unknown>).id
  return typeof id === 'string' ? id : ''
})

// A session page carries no container, and the conversation last opened outlives the page, so only
// the workspace of the session the route names may be used.
const containerId = computed(() => {
  const query = route.query.container

  if (typeof query === 'string') {
    return query
  }

  const last = lastChat.value

  return last && last.sessionId === routeId.value ? last.containerId : ''
})

const newChatPath = computed(() =>
  containerId.value ? `/?container=${encodeURIComponent(containerId.value)}` : '/',
)

useHotkey('Mod+N', () => void router.push(newChatPath.value))

// The platform convention for preferences, and the header's gear is the same destination; the page
// keeps its own section, so a plain /settings lands where the user left off. Already there: nothing
// to navigate, and pushing would only add a history entry behind the current one.
useHotkey('Mod+,', () => {
  if (route.path !== '/settings') {
    void router.push('/settings')
  }
})

// The page paints the caption strip itself, so the tokens it reads are reported to the main process,
// which paints the native overlay and the window background outside the renderer.
const canvas = document.createElement('canvas').getContext('2d')

const toHex = (cssColor: string) => {
  if (!canvas) {
    return cssColor
  }

  canvas.fillStyle = cssColor
  return canvas.fillStyle as string
}

const syncChromeColors = () => {
  if (!electronApi) {
    return
  }

  const tokens = getComputedStyle(document.documentElement)
  electronApi.setChromeColors({
    backgroundColor: toHex(tokens.getPropertyValue('--color-background-200')),
    symbolColor: toHex(tokens.getPropertyValue('--color-foreground')),
  })
}

let observer: MutationObserver | undefined

onMounted(() => {
  syncChromeColors()

  observer = new MutationObserver(syncChromeColors)
  observer.observe(document.documentElement, { attributeFilter: ['class'] })
})

onBeforeUnmount(() => observer?.disconnect())
</script>

<template>
  <header
    class="app-header shrink-0 flex gap-1 items-center select-none bg-background-200"
    :style="{ '--app-titlebar-height': `${titleBarHeight}px` }"
    @dragstart.prevent
  >
    <PButton
      icon
      variant="ghost"
      data-press-ok
      :aria-label="sidebarVisible ? $t('header.hideSidebar') : $t('header.showSidebar')"
      :title="
        sidebarVisible
          ? $t('header.hideSidebarShortcut', { mod: modKey })
          : $t('header.showSidebarShortcut', { mod: modKey })
      "
      @click="toggleSidebar()"
    >
      <ITablerLayoutSidebarFilled v-if="sidebarVisible" />
      <ITablerLayoutSidebar v-else />
    </PButton>

    <PLinkButton
      v-if="hasSidebar && !sidebarVisible"
      :href="newChatPath"
      variant="ghost"
      :aria-label="$t('chat.newChat')"
      :title="$t('chat.newChatShortcut', { mod: modKey })"
      icon
    >
      <ITablerCirclePlus2 />
    </PLinkButton>

    <span class="text-sm font-medium truncate ps-0.5 flex-1 text-foreground">{{ title }}</span>

    <PButton
      icon
      variant="ghost"
      data-press-ok
      :aria-label="rightVisible ? $t('header.hideRightPanel') : $t('header.showRightPanel')"
      :title="
        rightVisible
          ? $t('header.hideRightPanelShortcut', { mod: modKey })
          : $t('header.showRightPanelShortcut', { mod: modKey })
      "
      @click="toggleRight()"
    >
      <ITablerLayoutSidebarRightFilled v-if="rightVisible" />
      <ITablerLayoutSidebarRight v-else />
    </PButton>

    <PThemeSwitcher icon variant="ghost" />

    <Transition name="pxd-transition--fade-scale" mode="out-in">
      <PLinkButton
        v-if="hasSidebar"
        icon
        href="/settings"
        variant="ghost"
        data-press-ok
        :aria-label="$t('sidebar.settings')"
        :title="$t('sidebar.settings')"
      >
        <ITablerSettings />
      </PLinkButton>

      <PLinkButton v-else icon href="/" variant="ghost" data-press-ok>
        <ITablerHome />
      </PLinkButton>
    </Transition>
  </header>
</template>

<style>
.app-header {
  padding-block: 0.25rem;
  padding-inline-start: calc(env(titlebar-area-x, 5rem) + 0.25rem);
  padding-inline-end: calc(
    100% - env(titlebar-area-x, 5rem) - env(titlebar-area-width, calc(100% - 5rem)) + 0.25rem
  );
  block-size: env(titlebar-area-height, var(--app-titlebar-height, 2.5rem));
  -webkit-app-region: drag;
}

.app-header button,
.app-header a {
  -webkit-app-region: no-drag;
}

.pxd-theme-switcher svg {
  font-size: 0.6875rem;
}
</style>
