import type { EditorState, Extension } from '@codemirror/state'
import { RangeSetBuilder, StateEffect, StateField } from '@codemirror/state'
import type { DecorationSet } from '@codemirror/view'
import { Decoration, EditorView } from '@codemirror/view'

export const highlightedLinesEffect = StateEffect.define<number[]>()

const highlightedLine = Decoration.line({ class: 'cm-highlightedLine' })

const decorationsOf = (state: EditorState, lines: number[]): DecorationSet => {
  const builder = new RangeSetBuilder<Decoration>()

  for (const number of [...new Set(lines)].sort((a, b) => a - b)) {
    if (number < 1 || number > state.doc.lines) {
      continue
    }

    const { from } = state.doc.line(number)
    builder.add(from, from, highlightedLine)
  }

  return builder.finish()
}

/** Highlights follow their text through edits; only an effect re-pins them to line numbers. */
export const lineHighlight = (initial: number[] = []): Extension =>
  StateField.define<DecorationSet>({
    create: (state) => decorationsOf(state, initial),
    update(decorations, tr) {
      for (const effect of tr.effects) {
        if (effect.is(highlightedLinesEffect)) {
          return decorationsOf(tr.state, effect.value)
        }
      }

      return decorations.map(tr.changes)
    },
    provide: (field) => EditorView.decorations.from(field),
  })
