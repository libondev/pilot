<script setup lang="ts">
import { enUS, zhCN } from 'pxd/locales'
import { computed } from 'vue'
import { useRoute } from 'vue-router'
import AppHeader from './components/layout/AppHeader.vue'
import { effectiveLocale } from './composables/use-app-settings.js'
import { provideSidebar } from './contexts/sidebar.js'

const { isSidebarCollapsed, toggleSidebar } = provideSidebar()

const route = useRoute()
const hasSidebar = computed(() => route.meta.layout !== false)

const pxdLocale = computed(() => (effectiveLocale.value === 'zh-CN' ? zhCN : enUS))
</script>

<template>
  <PConfigProvider
    size="sm"
    role="application"
    :aria-label="$t('language.label')"
    :locale="pxdLocale"
    class="h-full flex flex-col"
  >
    <AppHeader
      :title="$t('app.name')"
      :sidebar-visible="!isSidebarCollapsed"
      :has-sidebar="hasSidebar"
      @toggle-sidebar="toggleSidebar"
    />

    <div class="app-content flex-1 min-h-0 flex flex-col border-t">
      <RouterView />
    </div>
  </PConfigProvider>
</template>
