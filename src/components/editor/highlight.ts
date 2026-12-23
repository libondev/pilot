import type { EditorState, Extension } from '@codemirror/state'
import type { DecorationSet } from '@codemirror/view'
import { HighlightStyle } from '@codemirror/language'
import { RangeSetBuilder, StateEffect, StateField } from '@codemirror/state'
import { Decoration, EditorView } from '@codemirror/view'
import { tags } from '@lezer/highlight'

const stringColor = 'color-mix(in lab, var(--color-blue-900) 65%, var(--color-foreground))'

export const highlightStyle = HighlightStyle.define([
  { tag: [tags.keyword, tags.operator, tags.character], color: 'var(--color-red-900)' },
  // The JS grammar tags `=>` as function(punctuation) instead of an operator tag
  { tag: tags.function(tags.punctuation), color: 'var(--color-red-900)' },
  // Lezer tags the member-access dot as derefOperator, but GitHub colors accessor punctuation as default text
  { tag: tags.derefOperator, color: 'var(--color-foreground)' },
  {
    tag: [
      tags.number,
      tags.bool,
      tags.null,
      tags.atom,
      tags.unit,
      tags.color,
      tags.self,
      tags.escape,
      tags.propertyName,
      tags.attributeName,
    ],
    color: 'var(--color-blue-900)',
  },
  { tag: [tags.string, tags.regexp], color: stringColor },
  {
    tag: [tags.variableName, tags.typeName, tags.className, tags.namespace, tags.labelName],
    color: 'var(--color-amber-900)',
  },
  {
    tag: [tags.function(tags.variableName), tags.function(tags.propertyName)],
    color: 'var(--color-purple-900)',
  },
  { tag: tags.tagName, color: 'var(--color-green-900)' },
  {
    tag: [tags.brace, tags.squareBracket, tags.separator, tags.punctuation, tags.comment],
    color: 'var(--color-foreground-secondary)',
  },
  { tag: tags.heading, color: 'var(--color-blue-900)', fontWeight: '600' },
  { tag: tags.strong, fontWeight: '600' },
  { tag: tags.emphasis, fontStyle: 'italic' },
  { tag: tags.strikethrough, textDecoration: 'line-through' },
  { tag: tags.quote, color: 'var(--color-green-900)' },
  { tag: tags.contentSeparator, color: 'var(--color-blue-900)', fontWeight: '600' },
  { tag: tags.processingInstruction, color: 'var(--color-foreground-secondary)' },
  { tag: [tags.link, tags.url], color: stringColor, textDecoration: 'underline' },
  { tag: tags.monospace, color: 'var(--color-blue-900)' },
  {
    tag: tags.inserted,
    color: 'var(--color-green-900)',
    backgroundColor: 'color-mix(in lab, var(--color-green-900) 20%, transparent)',
  },
  {
    tag: tags.deleted,
    color: 'var(--color-red-900)',
    backgroundColor: 'color-mix(in lab, var(--color-red-900) 20%, transparent)',
  },
  {
    tag: tags.changed,
    color: 'var(--color-amber-900)',
    backgroundColor: 'color-mix(in lab, var(--color-amber-900) 20%, transparent)',
  },
  { tag: tags.invalid, color: 'var(--color-red-900)', fontStyle: 'italic' },
])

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
