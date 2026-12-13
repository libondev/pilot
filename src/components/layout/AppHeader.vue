<script setup lang="ts">
import { useHotkey } from '@tanstack/vue-hotkeys'
import { computed, onMounted } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { titleBarHeight } from '../../../shared/ipc/ipc-api.js'
import { useNewChatPath } from '../../composables/chat/use-new-chat.js'
import { usePanesContext } from '../../contexts/panes.js'
import { modKey } from '../../i18n/shortcut.js'
import { electronApi } from '../../ipc/electron-api.js'
import ChatSearch from './ChatSearch.vue'
import ConversationBar from './ConversationBar.vue'

defineProps<{ inSettings: boolean }>()

const route = useRoute()
const router = useRouter()

// Provided once in App: the header owns the toggles, the columns read the same instance.
const { sidebar, right, toggleSidebar, toggleRight } = usePanesContext()
const sidebarVisible = computed(() => !sidebar.collapsed.value)
const rightVisible = computed(() => !right.collapsed.value)

const newChatPath = useNewChatPath()

useHotkey('Mod+N', () => void router.push(newChatPath.value))

useHotkey('Mod+,', () => {
  if (route.path !== '/settings') {
    void router.push('/settings')
  }
})

// The page paints the caption strip itself, so the tokens it reads are reported to the main process,
// which paints the native overlay outside the renderer.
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

onMounted(syncChromeColors)
</script>

<template>
  <header
    class="app-header shrink-0 flex items-center gap-1 select-none bg-background-200"
    :style="{ '--app-titlebar-height': `${titleBarHeight}px` }"
    @dragstart.prevent
  >
    <PButton
      icon-only
      data-press-ok
      variant="ghost"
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
      icon-only
      data-press-ok
      :href="newChatPath"
      variant="ghost"
      :aria-label="$t('chat.newChat')"
      :title="$t('chat.newChatShortcut', { mod: modKey })"
    >
      <ITablerPlusFilled />
    </PLinkButton>

    <ChatSearch />

    <ConversationBar />

    <PButton
      icon-only
      data-press-ok
      variant="ghost"
      class="ms-auto"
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

    <PThemeSwitcher variant="ghost" data-press-ok @toggle="syncChromeColors" />

    <PLinkButton v-if="inSettings" icon-only :href="newChatPath" variant="ghost" data-press-ok>
      <ITablerHome />
    </PLinkButton>

    <PLinkButton
      v-else
      icon-only
      href="/settings"
      variant="ghost"
      data-press-ok
      :aria-label="$t('sidebar.settings')"
      :title="$t('sidebar.settings')"
    >
      <ITablerSettings />
    </PLinkButton>
  </header>
</template>

<style>
.app-header {
  --app-header-start: calc(env(titlebar-area-x, 4.75rem) + 0.25rem);
  -webkit-app-region: drag;
  padding-inline-start: var(--app-header-start);
  padding-inline-end: calc(
    100% - env(titlebar-area-x, 4.75rem) - env(titlebar-area-width, calc(100% - 4.75rem)) + 0.25rem
  );
  block-size: env(titlebar-area-height, var(--app-titlebar-height, 2.5rem));
}

.app-header button,
.app-header a {
  -webkit-app-region: no-drag;
}
</style>
