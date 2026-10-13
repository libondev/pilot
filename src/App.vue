<script setup lang="ts">
import AppHeader from './components/AppHeader.vue'
</script>

<template>
  <PConfigProvider size="sm" class="h-full flex flex-col">
    <AppHeader title="Pilot" />

    <main class="app-main flex-1 min-h-0 overflow-y-auto border-t">
      <RouterView />
    </main>
  </PConfigProvider>
</template>
