<script setup lang="ts">
import type { PanelTarget } from '../../composables/layout/use-right-panel.js'
import type { Extension } from '@codemirror/state'
import type { DecorationSet, EditorView, ViewUpdate } from '@codemirror/view'
import { RangeSetBuilder } from '@codemirror/state'
import { Decoration, ViewPlugin } from '@codemirror/view'
import { computed } from 'vue'
import CodeEditor from '../editor/CodeEditor.vue'

const props = defineProps<{ target: PanelTarget }>()

const patch = computed(() => (props.target.kind === 'diff' ? props.target.patch : ''))

// `---`/`+++` are file headers, not removed/added lines, and would otherwise paint the first two
// lines of every patch in the change colors
const classOf = (text: string) => {
  if (text.startsWith('@@')) {
    return 'cm-diff-hunk'
  }

  if (text.startsWith('diff ') || text.startsWith('+++') || text.startsWith('---')) {
    return 'cm-diff-head'
  }

  if (text.startsWith('+')) {
    return 'cm-diff-added'
  }

  if (text.startsWith('-')) {
    return 'cm-diff-removed'
  }

  return ''
}

const decorate = (view: EditorView) => {
  const builder = new RangeSetBuilder<Decoration>()

  for (let number = 1; number <= view.state.doc.lines; number++) {
    const line = view.state.doc.line(number)
    const className = classOf(line.text)

    if (className) {
      builder.add(line.from, line.from, Decoration.line({ class: className }))
    }
  }

  return builder.finish()
}

const lineStyles: Extension = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet

    constructor(view: EditorView) {
      this.decorations = decorate(view)
    }

    update(update: ViewUpdate) {
      if (update.docChanged) {
        this.decorations = decorate(update.view)
      }
    }
  },
  { decorations: (plugin) => plugin.decorations },
)
</script>

<template>
  <div class="diff-view h-full">
    <CodeEditor
      :model-value="patch"
      language="diff"
      readonly
      :extensions="lineStyles"
    />
  </div>
</template>

<style>
.diff-view .cm-line.cm-diff-added {
  background-color: color-mix(in lab, var(--color-green-900) 10%, transparent);
  box-shadow: inset 2px 0 var(--color-green-900);
}

.diff-view .cm-line.cm-diff-removed {
  background-color: color-mix(in lab, var(--color-red-900) 10%, transparent);
  box-shadow: inset 2px 0 var(--color-red-900);
}

.diff-view .cm-line.cm-diff-hunk,
.diff-view .cm-line.cm-diff-head {
  background-color: color-mix(in lab, var(--color-foreground) 6%, transparent);
  color: var(--color-foreground-secondary);
}
</style>
