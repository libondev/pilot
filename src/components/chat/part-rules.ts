import type {
  ChatApprovalPause,
  ChatPart,
  ChatPicture,
  ChatSource,
  ChatToolPart,
} from '../../../shared/chat/chat.js'
import { sourcesOf } from '../../../shared/chat/tool-sources.js'
import { webBrowserName } from '../../../shared/tools/browser.js'
import { pictureToolOf } from '../../../shared/tools/generate-image.js'

/** Read alike by a call's own row and by the batch that folds it. */
export type ToolStatus = 'running' | 'error' | 'completed'

export const toolStatus = (part: ChatToolPart, streaming?: boolean): ToolStatus => {
  if (part.output === undefined) {
    return streaming === true ? 'running' : 'error'
  }

  return part.isError === true ? 'error' : 'completed'
}

/** An approval card takes the row's place, so its call must not be folded into a batch. */
export const heldForApproval = (
  part: ChatPart,
  approval: ChatApprovalPause | undefined,
  streaming?: boolean,
) =>
  streaming === true &&
  part.type === 'tool' &&
  part.output === undefined &&
  approval?.partId === part.id

/** `ordinal` numbers the reply's pictures from 1, and only for an output image. */
export type PartEntry = { part: ChatPart; ordinal?: number }

export const shownParts = (parts: readonly ChatPart[]) =>
  parts.filter(
    (part) =>
      part.type !== 'context' &&
      part.type !== 'tools' &&
      part.type !== 'suggestions' &&
      part.type !== 'changes',
  )

/** Hash and a trailing slash do not make a page a second source. */
const sourceKey = (url: string) => {
  try {
    const parsed = new URL(url)

    return `${parsed.host}${parsed.pathname.replace(/\/$/, '')}${parsed.search}`
  } catch {
    return url
  }
}

/** The pages a reply read, in first-seen order, with repeats across calls collapsed. */
export const sourcesOfParts = (parts: readonly ChatPart[]): ChatSource[] => {
  const seen = new Set<string>()
  const sources: ChatSource[] = []

  for (const part of parts) {
    if (part.type !== 'tool') {
      continue
    }

    for (const source of part.sources ?? sourcesOf(part.name, part.output) ?? []) {
      const key = sourceKey(source.url)

      if (seen.has(key)) {
        continue
      }

      seen.add(key)
      sources.push(source)
    }
  }

  return sources
}

/** A reply reads as blocks: prose stands alone, consecutive steps fold into one batch wherever the run
 * speaks to the reader again. A block's key is its first part, which stays put while a batch grows at
 * its tail — that is what keeps a fold open as parts are appended. */
export type PartBlock =
  | { kind: 'part'; key: string; entry: PartEntry }
  | { kind: 'steps'; key: string; entries: PartEntry[]; live: boolean }

type GroupOptions = {
  /** A batch that ends on this part is still in flight. */
  liveId: string
  approval?: ChatApprovalPause
  streaming?: boolean
}

/** A generated picture is the answer, not a step of one: it keeps its own card outside a batch. */
const isStep = (part: ChatPart) =>
  part.type === 'thinking' || (part.type === 'tool' && !pictureToolOf(part.name)?.answer)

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

/** The pictures one call returned, drawn outside every fold; the call keeps its arguments and text. */
export type ToolMedia = {
  /** What a group is keyed by and labelled with. */
  partId: string
  name: string
  /** Every picture of the call, in the order it returned them; the viewer walks this list. */
  images: readonly ChatPicture[]
  /** The ones the strip draws; a superseded picture draws nothing. */
  shown: readonly ChatPicture[]
}

/** A tool whose picture is the current state of a thing, so a newer one replaces it rather than
 * joining a set; anything not listed is read as a set. */
const liveMediaTools: ReadonlySet<string> = new Set([webBrowserName])

/** A strip stays a strip: past this many, a set puts the rest behind a count that opens the viewer. */
const maxShownMedia = 4

export const mediaOf = (parts: readonly ChatPart[]): ToolMedia[] => {
  const groups = parts.flatMap<ToolMedia>((part) =>
    // A picture that is the answer draws in its own card, at the size it was made for
    part.type === 'tool' && part.images?.length && !pictureToolOf(part.name)?.answer
      ? [{ partId: part.id, name: part.name, images: part.images, shown: part.images }]
      : [],
  )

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
