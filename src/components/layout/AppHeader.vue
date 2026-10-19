<script setup lang="ts">
import SettingsGearIcon from '@gdsicon/vue/settings-gear'
import { onBeforeUnmount, onMounted } from 'vue'

defineOptions({
  name: 'AppHeader',
})
defineProps<{
  title: string
  hasSidebar: boolean
  sidebarVisible: boolean
}>()

const emit = defineEmits<{ toggleSidebar: [] }>()

const { t } = useI18n()

const controls = window.electronAPI
const canvas = document.createElement('canvas').getContext('2d')

const toHex = (cssColor: string) => {
  if (!canvas) {
    return cssColor
  }

  canvas.fillStyle = cssColor
  return canvas.fillStyle as string
}

const syncChromeColors = () => {
  const tokens = getComputedStyle(document.documentElement)
  controls.setChromeColors({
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
    @dragstart.prevent
  >
    <span class="text-sm font-medium truncate flex-1 ps-0.5 text-foreground">{{ title }}</span>

    <PButton
      v-if="hasSidebar"
      icon
      variant="ghost"
      class="text-gray-900"
      :aria-label="sidebarVisible ? t('hideSidebar') : t('showSidebar')"
      :title="sidebarVisible ? t('hideSidebarShortcut') : t('showSidebarShortcut')"
      @click="emit('toggleSidebar')"
    >
      <ITablerLayoutSidebarFilled v-if="sidebarVisible" />
      <ITablerLayoutSidebar v-else />
    </PButton>

    <PLinkButton
      icon
      variant="ghost"
      href="/settings"
      inactive-class="text-gray-900"
      active-class="pointer-events-none text-gray-500"
    >
      <SettingsGearIcon />
    </PLinkButton>
  </header>
</template>

<style>
.app-header {
  padding-inline-start: calc(env(titlebar-area-x, 5rem) + 0.75rem);
  padding-inline-end: calc(
    100% - env(titlebar-area-x, 5rem) - env(titlebar-area-width, calc(100% - 5rem)) + 0.25rem
  );
  block-size: env(titlebar-area-height, 2.5rem);
  -webkit-app-region: drag;
}

.app-header button,
.app-header a {
  -webkit-app-region: no-drag;
}
</style>

<i18n lang="json">
{
  "en": {
    "hideSidebar": "Hide sidebar",
    "hideSidebarShortcut": "Hide sidebar (Ctrl+B)",
    "showSidebar": "Show sidebar",
    "showSidebarShortcut": "Show sidebar (Ctrl+B)"
  },
  "zh-CN": {
    "hideSidebar": "隐藏侧边栏",
    "hideSidebarShortcut": "隐藏侧边栏 (Ctrl+B)",
    "showSidebar": "显示侧边栏",
    "showSidebarShortcut": "显示侧边栏 (Ctrl+B)"
  }
}
</i18n>
