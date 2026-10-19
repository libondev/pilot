<script setup lang="ts">
import AppSidebar from '../components/layout/AppSidebar.vue'
import { useSidebarContext } from '../contexts/sidebar.js'

defineOptions({
  name: 'DefaultLayout',
})

const { sizes, minSize, isSidebarCollapsed } = useSidebarContext()
</script>

<template>
  <div class="app-body flex-1 min-h-0 flex" :class="{ 'sidebar-collapsed': isSidebarCollapsed }">
    <PResizable v-model="sizes" :min-size="minSize" unit="px">
      <template #leading>
        <AppSidebar />
      </template>

      <template #trailing>
        <main class="app-main h-full overflow-y-auto">
          <RouterView />
        </main>
      </template>
    </PResizable>
  </div>
</template>

<style>
.app-body.sidebar-collapsed .pxd-resizable-handle {
  display: none;
}
</style>
