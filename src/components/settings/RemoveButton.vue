<script setup lang="ts">
defineProps<{
  label: string
  confirm: string
}>()
</script>

<template>
  <PButton
    icon-only
    size="xs"
    variant="ghost"
    class="text-red-900"
    :title="label"
    :aria-label="label"
    :data-agent-confirm="confirm"
  >
    <ITablerTrash />
  </PButton>
</template>
