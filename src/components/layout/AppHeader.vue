<script setup lang="ts">
import { useHotkey } from '@tanstack/vue-hotkeys'
import { computed, onBeforeUnmount, onMounted } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { titleBarHeight } from '../../../shared/ipc/ipc-api.js'
import { activeChat } from '../../composables/chat/state.js'
import { useSidebarContext } from '../../contexts/sidebar.js'
import { electronApi } from '../../ipc/electron-api.js'

defineProps<{
  title: string
  hasSidebar: boolean
}>()

const route = useRoute()
const router = useRouter()

// The sidebar state is provided once in App and injected here: the header owns the toggle, and the
// layout that shows the sidebar reads the same instance.
const { collapsed, toggleSidebar } = useSidebarContext()
const sidebarVisible = computed(() => !collapsed.value)

const routeId = computed(() => {
  const id = (route.params as Record<string, unknown>).id
  return typeof id === 'string' ? id : ''
})

// A session page carries no container, and the open conversation outlives navigation, so only a
// session the route names may lend its workspace.
const containerId = computed(() => {
  const query = route.query.container

  if (typeof query === 'string') {
    return query
  }

  const session = activeChat.value?.session
  return session && session.id === routeId.value ? session.containerId : ''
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
      class="text-gray-900"
      :class="{ 'pointer-events-none opacity-50': !hasSidebar }"
      :aria-label="sidebarVisible ? $t('header.hideSidebar') : $t('header.showSidebar')"
      :title="sidebarVisible ? $t('header.hideSidebarShortcut') : $t('header.showSidebarShortcut')"
      @click="toggleSidebar()"
    >
      <ITablerLayoutSidebarFilled v-if="sidebarVisible" />
      <ITablerLayoutSidebar v-else />
    </PButton>

    <PLinkButton
      v-if="hasSidebar && !sidebarVisible"
      :href="newChatPath"
      variant="ghost"
      class="text-gray-900"
      :aria-label="$t('chat.newChat')"
      :title="$t('chat.newChatShortcut')"
      icon
    >
      <ITablerCirclePlus2 />
    </PLinkButton>

    <span class="text-sm font-medium truncate ps-0.5 flex-1 text-foreground">{{ title }}</span>

    <PThemeSwitcher icon variant="ghost" class="text-gray-900" />

    <PLinkButton
      href="/settings"
      variant="ghost"
      active-class="pointer-events-none opacity-50"
      inactive-class="text-gray-900"
      icon
    >
      <ITablerSettings />
    </PLinkButton>
  </header>
</template>

<style>
.app-header {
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
</style>
