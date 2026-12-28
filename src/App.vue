<script setup lang="ts">
import { enUS, zhCN } from 'pxd/locales'
import { computed, defineAsyncComponent } from 'vue'
import { useRoute } from 'vue-router'
import AppHeader from './components/layout/AppHeader.vue'
import AppRightPanel from './components/layout/AppRightPanel.vue'
import AppSidebar from './components/layout/AppSidebar.vue'
import { effectiveLocale } from './composables/use-app-settings.js'
import { useWindowTitle } from './composables/use-window-title.js'
import { providePanes } from './contexts/panes.js'

const SettingsSidebar = defineAsyncComponent(
  () => import('./components/settings/SettingsSidebar.vue'),
)

const { sidebar, right, sidebarMinSize, rightMinSize } = providePanes()
const { sizes: sidebarSizes, collapsed: sidebarCollapsed, defaultSizes: sidebarDefaults } = sidebar
const { sizes: rightSizes, collapsed: rightCollapsed, defaultSizes: rightDefaults } = right

useWindowTitle()

const route = useRoute()

const pxdLocale = computed(() => (effectiveLocale.value === 'zh-CN' ? zhCN : enUS))

// Both sidebars stay mounted, so a page change keeps the list's scroll position and its own switches
const inSettings = computed(() => route.meta.sidebar === 'settings')
</script>

<template>
  <PConfigProvider
    size="sm"
    role="application"
    :aria-label="$t('app.name')"
    :locale="pxdLocale"
    class="h-full flex flex-col"
  >
    <AppHeader />

    <div class="app-content flex-1 min-h-0 flex border-t">
      <PSplitter
        v-model="sidebarSizes"
        v-model:collapsed="sidebarCollapsed"
        :min-size="sidebarMinSize"
        :default-value="sidebarDefaults"
        unit="px"
        @change="sidebar.commitSize($event)"
        @reset="sidebar.commitSize($event)"
      >
        <template #leading>
          <aside class="flex size-full flex-col bg-background-200">
            <KeepAlive>
              <SettingsSidebar v-if="inSettings" />
              <AppSidebar v-else />
            </KeepAlive>
          </aside>
        </template>

        <template #trailing>
          <PSplitter
            v-model="rightSizes"
            v-model:collapsed="rightCollapsed"
            reverse
            unit="px"
            class="secondary-sidebar"
            :min-size="rightMinSize"
            :default-value="rightDefaults"
            @change="right.commitSize($event)"
            @reset="right.commitSize($event)"
          >
            <template #leading>
              <main class="h-full overflow-x-clip bg-background-100">
                <RouterView />
              </main>
            </template>

            <template #trailing>
              <AppRightPanel />
            </template>
          </PSplitter>
        </template>
      </PSplitter>
    </div>

    <PMessage offset="50" />
  </PConfigProvider>
</template>
