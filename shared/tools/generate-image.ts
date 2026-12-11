import type { ChatUsageRequest } from '../chat/chat.js'
import { isRecord } from '../core/guards.js'

/** The tool name the run engine and the reply both key on. */
export const generateImageName = 'generate_image'

/** The prompt a stored call carried; a hand-edited row has none. */
export const generateImagePromptOf = (input: string): string => {
  try {
    const value: unknown = JSON.parse(input)

    return isRecord(value) && typeof value.prompt === 'string' ? value.prompt : ''
  } catch {
    return ''
  }
}

export type ReferenceImage = { data: string; mimeType: string }

type GeneratedImage = ReferenceImage

/** What one drawing call returned: the pictures, any words beside them, and its billable request. */
export type GeneratedImages = {
  images: GeneratedImage[]
  text: string
  /** Absent when the provider reported no usage. */
  request?: ChatUsageRequest
}

/** What a drawing call may carry beyond its prompt. */
export type DrawImageOptions = {
  /** Reference pictures attached to edit or guide the generated output. */
  images?: readonly ReferenceImage[]
  aspectRatio?: string
  /** A resolution tier such as `1K`, `2K` or `4K`; adapters that name no tier ignore it. */
  size?: string
  signal?: AbortSignal
}

/**
 * What a tool that answers with pictures needs from the reply: a second picture tool declares itself
 * here, and the fold, the media strip and the redraw action all read the same declaration.
 */
type PictureTool = {
  /** Its pictures are the answer: own card at answer size, outside a fold and out of the media strip. */
  answer: boolean
  /** Its stored arguments can be run again to replace the pictures. */
  redraw: boolean
}

const pictureTools: Readonly<Record<string, PictureTool>> = {
  [generateImageName]: { answer: true, redraw: true },
}

export const pictureToolOf = (name: string): PictureTool | undefined => pictureTools[name]
