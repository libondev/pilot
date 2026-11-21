import type {
  ChatApprovalPause,
  ChatPart,
  ChatPicture,
  ChatToolPart,
} from '../../../shared/chat/chat.js'
import { pilotBrowserName } from '../../../shared/tools/browser.js'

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

/**
 * What of a reply is drawn: declarations, the old context part, follow-ups and the turn's file
 * summary are not its words.
 */
export const shownParts = (parts: readonly ChatPart[]) =>
  parts.filter(
    (part) =>
      part.type !== 'context' &&
      part.type !== 'tools' &&
      part.type !== 'suggestions' &&
      part.type !== 'changes',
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

/**
 * The pictures one call returned. Pictures are an answer of their own rather than a detail of the
 * call, so the reply draws them outside every fold; the call keeps its arguments and its text.
 */
export type ToolMedia = {
  /** The call that returned them: what a group is keyed by and labelled with. */
  partId: string
  name: string
  /** Every picture of the call, in the order it returned them; the viewer walks this list. */
  images: readonly ChatPicture[]
  /** The ones the strip draws. A picture a newer one superseded draws nothing. */
  shown: readonly ChatPicture[]
}

/**
 * Tools whose picture is the current state of one thing rather than a set of results: a second
 * screenshot of the same page replaces the first instead of joining it. A tool that returns
 * something else adds no entry here, and its pictures are read as a set.
 */
const liveMediaTools: ReadonlySet<string> = new Set([pilotBrowserName])

/**
 * A strip stays a strip: past this many, a set puts the rest behind a count that opens the viewer.
 */
const maxShownMedia = 4

/** What of a batch's calls is drawn as pictures, one group per call, oldest first. */
export const mediaOf = (parts: readonly ChatPart[]): ToolMedia[] => {
  const groups = parts.flatMap<ToolMedia>((part) =>
    part.type === 'tool' && part.images?.length
      ? [{ partId: part.id, name: part.name, images: part.images, shown: part.images }]
      : [],
  )

  // Only the newest live view is the thing as it is now; the ones before it are history
  let newestLive = -1

  groups.forEach((group, at) => {
    if (liveMediaTools.has(group.name)) {
      newestLive = at
    }
  })

  return groups.map((group, at) => {
    if (!liveMediaTools.has(group.name)) {
      return { ...group, shown: group.images.slice(0, maxShownMedia) }
    }

    return { ...group, shown: at === newestLive ? group.images.slice(-1) : [] }
  })
}

/** Every picture a strip holds, superseded ones included: what a count in a folded header opens. */
export const mediaImagesOf = (media: readonly ToolMedia[]) => media.flatMap((group) => group.images)
