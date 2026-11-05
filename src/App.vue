<script setup lang="ts">
import { enUS, zhCN } from 'pxd/locales'
import { computed } from 'vue'
import { useRoute } from 'vue-router'
import AppHeader from './components/layout/AppHeader.vue'
import { effectiveLocale } from './composables/use-app-settings.js'
import { providePanes } from './contexts/panes.js'

// Provided once; the header injects it to offer the two toggles and the layout injects it to show the
// columns.
providePanes()

const route = useRoute()

const pxdLocale = computed(() => (effectiveLocale.value === 'zh-CN' ? zhCN : enUS))
const hasSidebar = computed(() => route.meta.layout !== false)
</script>

<template>
  <PConfigProvider
    size="sm"
    role="application"
    :aria-label="$t('app.name')"
    :locale="pxdLocale"
    class="h-full flex flex-col"
  >
    <AppHeader :title="$t('app.name')" :has-sidebar="hasSidebar" />

    <div class="app-content flex-1 min-h-0 flex flex-col border-t">
      <RouterView />
    </div>
  </PConfigProvider>
</template>

<style>
.app-content {
  zoom: var(--app-zoom, 1);
}

body .pxd-modal {
  zoom: var(--app-zoom, 1);
  max-height: min(calc(800px / var(--app-zoom, 1)), calc(80dvh / var(--app-zoom, 1)));
}

body .pxd-popover--wrapper .pxd-popover--container {
  zoom: var(--app-zoom, 1);
  max-height: min(calc(800px / var(--app-zoom, 1)), calc(80dvh / var(--app-zoom, 1)));
}

body .pxd-message {
  zoom: var(--app-zoom, 1);
}
</style>
