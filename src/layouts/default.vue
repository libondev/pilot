<script setup lang="ts">
import AppRightPanel from '../components/layout/AppRightPanel.vue'
import AppSidebar from '../components/layout/AppSidebar.vue'
import { usePanesContext } from '../contexts/panes.js'

const { sidebar, right, sidebarMinSize, rightMinSize } = usePanesContext()
const { sizes: sidebarSizes, collapsed: sidebarCollapsed, defaultSizes: sidebarDefaults } = sidebar
const { sizes: rightSizes, collapsed: rightCollapsed, defaultSizes: rightDefaults } = right
</script>

<template>
  <div class="flex-1 min-h-0 flex">
    <PSplitter
      v-model="sidebarSizes"
      v-model:collapsed="sidebarCollapsed"
      :min-size="sidebarMinSize"
      :default-value="sidebarDefaults"
      unit="px"
    >
      <template #leading>
        <AppSidebar />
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
        >
          <template #leading>
            <main class="app-main h-full overflow-y-auto overflow-x-clip">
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
</template>

<style>
.secondary-sidebar [data-collapsed='true'] {
  pointer-events: none;
}
</style>
