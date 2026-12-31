<script setup lang="ts">
import type { LanguageName } from './languages.js'
import type { Diagnostic } from '@codemirror/lint'
import type { Extension } from '@codemirror/state'
import {
  autocompletion,
  closeBrackets,
  closeBracketsKeymap,
  completeAnyWord,
  completionKeymap,
} from '@codemirror/autocomplete'
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands'
import {
  bracketMatching,
  codeFolding,
  foldGutter,
  foldKeymap,
  indentOnInput,
  indentUnit,
  syntaxHighlighting,
} from '@codemirror/language'
import { lintGutter, linter } from '@codemirror/lint'
import { highlightSelectionMatches, search, searchKeymap } from '@codemirror/search'
import { Compartment, EditorState } from '@codemirror/state'
import {
  EditorView,
  drawSelection,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
  placeholder as Placeholder,
  tooltips,
} from '@codemirror/view'
import { useResizeObserver } from 'pxd/composables/use-resize-observer'
import { isNil } from 'pxd/utils/is'
import { onBeforeUnmount, onMounted, shallowRef, watch } from 'vue'
import { highlightStyle, highlightedLinesEffect, lineHighlight } from './highlight.js'
import { languages } from './languages.js'

const model = defineModel<string>({ required: true })

const props = defineProps<{
  placeholder?: string
  autofocus?: boolean
  readonly?: boolean
  wrap?: boolean
  language?: LanguageName
  validate?: (text: string) => Diagnostic[]
  formatPaste?: (text: string) => string | undefined
  /** Read at mount only: a panel tab rebuilds its view instead of reconfiguring it. */
  extensions?: Extension
  /** 1-based line numbers, updatable while the view is alive. */
  highlightedLines?: number[]
  /** 1-based location to scroll into view once the document is loaded. */
  revealLine?: number
  revealColumn?: number
}>()

const emit = defineEmits<{ submit: [] }>()

const { t } = useI18n()

const phrases = (): Extension =>
  EditorState.phrases.of({
    Find: t('editor.search.find'),
    Replace: t('editor.search.replace'),
    next: t('editor.search.next'),
    previous: t('editor.search.previous'),
    all: t('editor.search.all'),
    'match case': t('editor.search.matchCase'),
    regexp: t('editor.search.regexp'),
    'by word': t('editor.search.byWord'),
    replace: t('editor.search.replace'),
    'replace all': t('editor.search.replaceAll'),
    close: t('editor.search.close'),
  })

const host = shallowRef<HTMLElement>()
const editable = new Compartment()
const presentation = new Compartment()
const languageCompartment = new Compartment()

let view: EditorView | undefined
let syncedText = ''
let lastHostSize: { width: number; height: number } | undefined
let resizeTimer: ReturnType<typeof setTimeout> | undefined
/** The line kept in place across a resize; merge widgets' height estimates can drift the anchor. */
let resizeAnchor: { pos: number; delta: number } | undefined

const clearResizeAnchor = () => {
  if (resizeTimer !== undefined) {
    clearTimeout(resizeTimer)
    resizeTimer = undefined
  }

  resizeAnchor = undefined
}

const restoreResizeAnchor = (target: EditorView) => {
  if (!resizeAnchor) {
    return
  }

  const scroller = target.scrollDOM
  const top = target.lineBlockAt(resizeAnchor.pos).top - resizeAnchor.delta

  if (Math.abs(scroller.scrollTop - top) > 0.5) {
    scroller.scrollTop = top
  }
}

// CodeMirror throttles resize measures; re-measure each size and hold the top line while a drag
// reflows wrapped merge chunks.
useResizeObserver(host, (items) => {
  const entry = items.at(-1)?.entry
  const target = view

  if (!entry || !target) {
    return
  }

  const { width, height } = entry.contentRect

  if (!lastHostSize) {
    lastHostSize = { width, height }
    target.requestMeasure()

    return
  }

  if (lastHostSize.width === width && lastHostSize.height === height) {
    return
  }

  lastHostSize = { width, height }

  const scroller = target.scrollDOM
  const atBottom = scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop <= 4

  if (!resizeAnchor && !atBottom && scroller.scrollHeight > scroller.clientHeight + 1) {
    const block = target.lineBlockAtHeight(scroller.scrollTop)
    resizeAnchor = { pos: block.from, delta: block.top - scroller.scrollTop }
  }

  if (resizeTimer !== undefined) {
    clearTimeout(resizeTimer)
  }

  resizeTimer = setTimeout(() => {
    resizeAnchor = undefined
    resizeTimer = undefined
  }, 120)

  target.requestMeasure()
})

// `EditorState.readOnly` refuses changes while Ctrl+A and Ctrl+C keep working; `editable: false`
// would take focus and selection with it, and a preview nobody can select is a picture of the file.
const editableOf = (readonly: boolean): Extension =>
  readonly ? [EditorState.readOnly.of(true)] : []

const presentationOf = (readonly: boolean, wrap: boolean): Extension => [
  ...(wrap ? [EditorView.lineWrapping] : []),
  ...(readonly ? [] : [highlightActiveLine(), highlightActiveLineGutter()]),
]

// Only a paste that replaces the whole document can be reformatted without moving the caret to a
// place the user did not aim at
const onPaste = (event: ClipboardEvent, target: EditorView): boolean => {
  const format = props.formatPaste
  const pasted = event.clipboardData?.getData('text')
  const { from, to } = target.state.selection.main

  if (!format || !pasted || from !== 0 || to !== target.state.doc.length) {
    return false
  }

  const replacement = format(pasted)

  if (isNil(replacement)) {
    return false
  }

  event.preventDefault()
  target.dispatch({
    changes: { from: 0, to: target.state.doc.length, insert: replacement },
    selection: { anchor: replacement.length },
  })

  return true
}

const extensionsOf = (): Extension[] => [
  languageCompartment.of([]),
  ...(props.extensions ? [props.extensions] : []),
  lineHighlight(props.highlightedLines ?? []),
  history(),
  drawSelection(),
  bracketMatching(),
  closeBrackets(),
  // No installed parser ships a completion source, so the document's own words are the source
  autocompletion({ override: [completeAnyWord] }),
  codeFolding(),
  indentOnInput(),
  indentUnit.of('  '),
  EditorState.tabSize.of(2),
  EditorView.editorAttributes.of({ class: 'pxd-editor' }),
  Placeholder(props.placeholder ?? ''),
  syntaxHighlighting(highlightStyle),
  editable.of(editableOf(props.readonly === true)),
  presentation.of(presentationOf(props.readonly === true, props.wrap !== false)),
  lineNumbers(),
  foldGutter(),
  ...(props.validate
    ? [
        lintGutter(),
        linter((target) => props.validate?.(target.state.doc.toString()) ?? [], { delay: 250 }),
      ]
    : []),
  search({ top: true }),
  phrases(),
  highlightSelectionMatches(),
  // The modal clips its content, so a tooltip mounted inside would be cut off; on body it is
  // positioned against the viewport instead
  tooltips({ parent: document.body }),
  keymap.of([
    {
      key: 'Mod-Enter',
      run: () => {
        emit('submit')

        return true
      },
    },
    {
      key: 'Mod-s',
      run: () => {
        if (props.readonly) {
          return false
        }

        emit('submit')

        return true
      },
    },
    ...closeBracketsKeymap,
    ...completionKeymap,
    ...searchKeymap,
    ...foldKeymap,
    ...defaultKeymap,
    ...historyKeymap,
    indentWithTab,
  ]),
  EditorView.domEventHandlers({
    paste: onPaste,
    mousedown: () => {
      clearResizeAnchor()

      return false
    },
    wheel: () => {
      clearResizeAnchor()

      return false
    },
    touchstart: () => {
      clearResizeAnchor()

      return false
    },
  }),
  EditorView.updateListener.of((update) => {
    if (update.docChanged) {
      syncedText = update.state.doc.toString()
      model.value = syncedText
    }

    restoreResizeAnchor(update.view)
  }),
]

watch(
  () => [props.readonly, props.wrap] as const,
  ([readonly, wrap]) => {
    view?.dispatch({
      effects: [
        editable.reconfigure(editableOf(readonly === true)),
        presentation.reconfigure(presentationOf(readonly === true, wrap !== false)),
      ],
    })
  },
)

// The model is also written from outside (the format button), so replay an outside change into the
// view as one edit, which keeps it undoable
watch(
  () => model.value,
  (value) => {
    if (!view || value === syncedText) {
      return
    }

    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: value } })
  },
)

watch(
  () => props.highlightedLines,
  (lines) => view?.dispatch({ effects: highlightedLinesEffect.of(lines ?? []) }),
  { deep: true },
)

// The transition rule has to outlive the decoration so removing it can fade back to transparent.
const highlighting = shallowRef(false)
let highlightOffTimer: ReturnType<typeof setTimeout> | undefined

watch(
  () => props.highlightedLines?.length,
  (count) => {
    clearTimeout(highlightOffTimer)

    if (count) {
      highlighting.value = true

      return
    }

    highlightOffTimer = setTimeout(() => {
      highlighting.value = false
    }, 200)
  },
  { immediate: true },
)

onBeforeUnmount(() => clearTimeout(highlightOffTimer))

const reveal = () => {
  const line = props.revealLine

  if (!view || line === undefined || line < 1 || line > view.state.doc.lines) {
    return
  }

  const target = view.state.doc.line(line)
  const column = Math.min(Math.max(props.revealColumn ?? 1, 1), target.length + 1)

  view.dispatch({
    effects: EditorView.scrollIntoView(target.from + column - 1, { y: 'center' }),
  })
}

watch(() => [props.revealLine, props.revealColumn] as const, reveal)

onMounted(() => {
  if (!host.value) {
    return
  }

  view = new EditorView({
    state: EditorState.create({ doc: model.value, extensions: extensionsOf() }),
    parent: host.value,
  })

  syncedText = model.value

  reveal()

  if (props.autofocus) {
    view.focus()
  }

  void Promise.resolve(languages[props.language ?? 'json']()).then((loaded) => {
    view?.dispatch({ effects: languageCompartment.reconfigure(loaded) })
  })
})

onBeforeUnmount(() => {
  clearResizeAnchor()
  view?.destroy()
  view = undefined
})
</script>

<template>
  <div
    ref="host"
    class="code-editor h-full"
    :data-readonly="readonly || undefined"
    :data-highlighted="highlighting || undefined"
  />
</template>

<style>
.code-editor .pxd-editor {
  height: 100%;
  font-size: 0.875rem;
  color: var(--color-foreground);
  background-color: transparent;
}

.code-editor .pxd-editor.cm-focused {
  outline: none;
}

.code-editor .pxd-editor .cm-scroller {
  scrollbar-gutter: stable;
  font-family: var(--font-mono, ui-monospace, Menlo, monospace);
  line-height: 1.6;
}

.code-editor .pxd-editor .cm-content {
  padding: 10px 0;
  caret-color: var(--color-foreground);
}

.code-editor[data-readonly] .pxd-editor .cm-content {
  caret-color: transparent;
}

.code-editor[data-readonly] .pxd-editor .cm-cursorLayer {
  display: none;
}

.code-editor .pxd-editor .cm-line {
  padding-block: 0;
  padding-inline: 9px 12px;
  border-inline-start: 3px solid transparent;
}

.code-editor[data-highlighted] .pxd-editor .cm-line {
  transition: background-color 0.2s ease-out;
}

:root[data-motion-reduced] .code-editor[data-highlighted] .pxd-editor .cm-line {
  transition: none;
}

@media (prefers-reduced-motion: reduce) {
  .code-editor[data-highlighted] .pxd-editor .cm-line {
    transition: none;
  }
}

.code-editor .pxd-editor .cm-placeholder {
  color: var(--color-foreground-secondary);
}

.code-editor .pxd-editor .cm-gutters {
  width: 4rem;
  min-width: 4rem;
  flex-shrink: 0;
  background-color: var(--color-background-100) !important;
  border: none !important;
  color: var(--color-foreground-secondary);
}

.code-editor .pxd-editor .cm-gutter.cm-changeGutter {
  display: none !important;
}

.code-editor .pxd-editor .cm-lineNumbers {
  flex: 1;
}

.code-editor .pxd-editor .cm-highlightedLine {
  background-color: var(--color-amber-300);
}

.code-editor .pxd-editor .cm-activeLine {
  background-color: transparent;
}

.code-editor .pxd-editor .cm-activeLineGutter {
  background-color: transparent;
  color: var(--color-foreground);
}

.code-editor .pxd-editor .cm-foldPlaceholder {
  padding-inline: 4px;
  background-color: color-mix(in lab, var(--color-foreground) 10%, transparent);
  border: none;
  color: inherit;
}

.code-editor .pxd-editor .cm-selectionBackground,
.code-editor .pxd-editor.cm-focused .cm-selectionBackground,
.code-editor .pxd-editor ::selection {
  background-color: color-mix(in lab, var(--color-primary) 22%, transparent);
}

.code-editor .pxd-editor .cm-selectionMatch {
  background-color: color-mix(in lab, var(--color-primary) 14%, transparent);
}

.code-editor .pxd-editor .cm-matchingBracket,
.code-editor .pxd-editor.cm-focused .cm-matchingBracket {
  background-color: color-mix(in lab, var(--color-primary) 18%, transparent);
  outline: 1px solid var(--color-foreground-secondary);
}

.code-editor .pxd-editor .cm-panel.cm-search {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px 8px;
  padding: 8px 30px 8px 8px;
  background-color: var(--color-background-200);
  color: var(--color-foreground);
  font: inherit;
}

/* The separator CodeMirror puts before the replace row doubles as the flex line break, at no height */
.code-editor .pxd-editor .cm-panel.cm-search br {
  flex-basis: 100%;
  height: 0;
  margin: 0;
  border: none;
}

.code-editor .pxd-editor .cm-panel.cm-search input {
  margin: 0;
}

.code-editor .pxd-editor .cm-panel.cm-search button,
.code-editor .pxd-editor .cm-panel.cm-search label {
  margin: 0;
  flex: none;
}

.code-editor .pxd-editor .cm-panel.cm-search label {
  display: flex;
  align-items: center;
  gap: 4px;
  color: var(--color-foreground-secondary);
  font-size: 0.75rem;
  white-space: nowrap;
}

.code-editor .pxd-editor .cm-panel.cm-search input[type='checkbox'] {
  margin: 0;
  accent-color: var(--color-primary);
}

.code-editor .pxd-editor .cm-panel.cm-search [name='close'] {
  position: absolute;
  top: 11px;
  inset-inline-end: 6px;
  padding: 2px 4px;
  border: none;
  border-radius: var(--radius-sm);
  background-color: transparent;
  color: var(--color-foreground-secondary);
  font-size: 14px;
  line-height: 1;
  cursor: pointer;
}

.code-editor .pxd-editor .cm-panel.cm-search [name='close']:hover {
  background-color: var(--color-background-hover);
}

.code-editor .pxd-editor .cm-panel.cm-search .cm-textfield {
  flex: 1 1 8rem;
  min-width: 5rem;
  padding: 3px 8px;
  border: 1px solid color-mix(in lab, var(--color-foreground) 16%, transparent);
  border-radius: 4px;
  outline: none;
  background-color: var(--color-background-100);
  color: inherit;
  font-size: 0.75rem;
  line-height: 1.6;
}

.code-editor .pxd-editor .cm-panel.cm-search .cm-textfield:focus {
  border-color: var(--color-primary);
}

.code-editor .pxd-editor .cm-panel.cm-search .cm-button {
  padding: 3px 8px;
  border: 1px solid color-mix(in lab, var(--color-foreground) 14%, transparent);
  border-radius: 4px;
  background-image: none;
  background-color: var(--color-background-100);
  color: var(--color-gray-900);
  font-size: 0.75rem;
  line-height: 1.6;
  white-space: nowrap;
  cursor: pointer;
}

.code-editor .pxd-editor .cm-panel.cm-search .cm-button:hover,
.code-editor .pxd-editor .cm-panel.cm-search .cm-button:active {
  background-image: none;
  background-color: color-mix(in lab, var(--color-background-100) 88%, var(--color-foreground));
}

.cm-tooltip {
  border: 1px solid color-mix(in lab, var(--color-foreground) 14%, transparent) !important;
  border-radius: 6px;
  background-color: var(--color-background-200) !important;
  color: var(--color-foreground);
}
</style>
