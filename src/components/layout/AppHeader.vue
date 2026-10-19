<script setup lang="ts">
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
      :aria-label="sidebarVisible ? $t('header.hideSidebar') : $t('header.showSidebar')"
      :title="sidebarVisible ? $t('header.hideSidebarShortcut') : $t('header.showSidebarShortcut')"
      @click="emit('toggleSidebar')"
    >
      <ITablerLayoutSidebarFilled v-if="sidebarVisible" />
      <ITablerLayoutSidebar v-else />
    </PButton>

    <PThemeSwitcher icon variant="ghost" class="text-gray-900" />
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
