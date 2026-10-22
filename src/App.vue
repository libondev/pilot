<script setup lang="ts">
import { enUS, zhCN } from 'pxd/locales'
import { computed } from 'vue'
import { useRoute } from 'vue-router'
import AppHeader from './components/layout/AppHeader.vue'
import { effectiveLocale } from './composables/use-app-settings.js'
import { provideSidebar } from './contexts/sidebar.js'

const { collapsed, toggleSidebar } = provideSidebar()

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
    <AppHeader
      :title="$t('app.name')"
      :sidebar-visible="!collapsed"
      :has-sidebar="hasSidebar"
      @toggle-sidebar="toggleSidebar"
    />

    <div class="app-content flex-1 min-h-0 flex flex-col border-t">
      <RouterView />
    </div>
  </PConfigProvider>
</template>
