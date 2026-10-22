<script setup lang="ts">
import AppSidebar from '../components/layout/AppSidebar.vue'
import { useSidebarContext } from '../contexts/sidebar.js'

const { sizes, collapsed, minSize, defaultSizes } = useSidebarContext()
</script>

<template>
  <div class="flex-1 min-h-0 flex">
    <PResizable
      v-model="sizes"
      v-model:collapsed="collapsed"
      :min-size="minSize"
      :default-value="defaultSizes"
      unit="px"
    >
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
