<script setup lang="ts">
import type { Extension } from '@codemirror/state'
import { unifiedMergeView } from '@codemirror/merge'
import { computed } from 'vue'
import { appSettings } from '../../composables/use-app-settings.js'
import CodeEditor from '../editor/CodeEditor.vue'
import { languageOfPath } from '../editor/language-of.js'

const props = defineProps<{ path: string; original: string; current: string }>()

const language = computed(() => languageOfPath(props.path))

// Read once at mount: a new version of the file remounts this view through the parent's key
const merge = computed<Extension>(() =>
  unifiedMergeView({
    original: props.original,
    highlightChanges: true,
    gutter: true,
    mergeControls: false,
    collapseUnchanged: { margin: 3, minSize: 4 },
  }),
)
</script>

<template>
  <div class="file-diff min-h-0">
    <CodeEditor
      :model-value="current"
      readonly
      :language="language"
      :wrap="appSettings.wrapPreview"
      :extensions="merge"
    />
  </div>
</template>

<style>
.file-diff .pxd-editor .cm-line.cm-changedLine {
  border-left-color: var(--color-green-900);
  background-color: color-mix(in lab, var(--color-green-900) 20%, transparent) !important;
}

.file-diff .cm-changedText,
.file-diff .cm-deletedText {
  background: transparent !important;
}

.file-diff .cm-deletedChunk {
  padding-block: 0;
  padding-inline: 9px 12px;
  border-inline-start: 3px solid var(--color-red-900);
  background-color: color-mix(in lab, var(--color-red-900) 20%, transparent) !important;
}

.file-diff .cm-collapsedLines {
  color: var(--color-foreground-secondary) !important;
  background: color-mix(in lab, var(--color-foreground) 5%, transparent) !important;
}
</style>
