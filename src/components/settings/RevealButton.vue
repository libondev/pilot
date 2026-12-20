<script setup lang="ts">
import { electronApi as api } from '../../ipc/electron-api.js'

defineProps<{
  label: string
  path: string
}>()

const reveal = (path: string) => {
  void api?.files.reveal(path)
}
</script>

<template>
  <PButton
    icon-only
    size="xs"
    variant="ghost"
    :title="label"
    :aria-label="label"
    @click="reveal(path)"
  >
    <ITablerFolderOpen />
  </PButton>
</template>
