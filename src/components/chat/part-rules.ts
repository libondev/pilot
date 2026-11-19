import type { ChatApprovalPause, ChatPart, ChatToolPart } from '../../../shared/chat/chat.js'

/** Where a call stands, read the same way by its own row and by the batch that folds it. */
export type ToolStatus = 'running' | 'error' | 'completed'

export const toolStatus = (part: ChatToolPart, streaming?: boolean): ToolStatus => {
  if (part.output === undefined) {
    return streaming === true ? 'running' : 'error'
  }

  return part.isError === true ? 'error' : 'completed'
}

/**
 * An ask only the user can answer replaces its call: the card takes the row's place, so the part
 * must not be folded into a batch where nobody would see the question.
 */
export const heldForApproval = (
  part: ChatPart,
  approval: ChatApprovalPause | undefined,
  streaming?: boolean,
) =>
  streaming === true &&
  part.type === 'tool' &&
  part.output === undefined &&
  approval?.partId === part.id

/** A part and, for an output image, where it stands among the reply's pictures. */
export type PartEntry = { part: ChatPart; ordinal?: number }

/** What of a reply is drawn: declarations, the old context part and follow-ups are not its words. */
export const shownParts = (parts: readonly ChatPart[]) =>
  parts.filter(
    (part) => part.type !== 'context' && part.type !== 'tools' && part.type !== 'suggestions',
  )

/**
 * A reply is read as blocks: prose stands on its own, while consecutive steps fold into one batch.
 * A batch breaks wherever the run says something to the reader again, so what is folded is always a
 * stretch the model worked through without answering.
 *
 * A block's key is its first part, which stays put while a batch grows at its tail — that is what
 * keeps the fold open across the parts a run keeps appending to it.
 */
export type PartBlock =
  | { kind: 'part'; key: string; entry: PartEntry }
  | { kind: 'steps'; key: string; entries: PartEntry[]; live: boolean }

type GroupOptions = {
  /** The part the run is still writing: a batch that ends on it is still in flight. */
  liveId: string
  approval?: ChatApprovalPause
  streaming?: boolean
}

const isStep = (part: ChatPart) => part.type === 'tool' || part.type === 'thinking'

export const groupParts = (parts: readonly ChatPart[], options: GroupOptions): PartBlock[] => {
  const blocks: PartBlock[] = []
  let run: PartEntry[] = []
  let images = 0

  const flush = () => {
    const first = run[0]

    if (!first) {
      return
    }

    blocks.push(
      run.length > 1
        ? {
            kind: 'steps',
            key: `steps:${first.part.id}`,
            entries: run,
            live: run.at(-1)?.part.id === options.liveId,
          }
        : { kind: 'part', key: `part:${first.part.id}`, entry: first },
    )

    run = []
  }

  for (const part of parts) {
    const entry: PartEntry = {
      part,
      ordinal: part.type === 'output-image' ? ++images : undefined,
    }

    if (isStep(part) && !heldForApproval(part, options.approval, options.streaming)) {
      run.push(entry)
      continue
    }

    flush()
    blocks.push({ kind: 'part', key: `part:${part.id}`, entry })
  }

  flush()

  return blocks
}

export const partsOf = (entries: readonly PartEntry[]) => entries.map((entry) => entry.part)
