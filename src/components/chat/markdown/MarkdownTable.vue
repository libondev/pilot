<script setup lang="ts">
import type { MarkdownNode } from './node.js'

defineOptions({ inheritAttrs: false })

defineProps<{ __node?: MarkdownNode }>()
</script>

<template>
  <div class="typeset-scroll">
    <table v-bind="$attrs">
      <slot />
    </table>
  </div>
</template>
