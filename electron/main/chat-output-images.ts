import type { ChatImage } from '../../shared/chat/chat.js'
import {
  chatImageBytesOf,
  isChatImageMimeType,
  maxChatImageBytes,
  maxChatImagesTotalBytes,
  maxChatOutputImages,
} from '../../shared/chat/chat.js'
import { isRecord } from '../../shared/core/guards.js'
import { imageMimeTypeOf, inlineImageOf, isBase64 } from '../../shared/core/image-bytes.js'

/**
 * Pictures a provider streams beside its text. Pi's `AssistantMessage` has no block for them, so the
 * normalized stream drops them; `onProviderStreamEvent` is the one place the raw chunk still exists.
 */

const remoteUrlPattern = /^https?:\/\//

const base64Char = (char: string) => (char === '-' ? '+' : char === '_' ? '/' : '')

/** Skip lets a chunk that repeats a picture the run already holds fail before the payload is scanned. */
type SkipPayload = (data: string) => boolean

const accepted = (
  mimeType: string,
  data: string,
  skip?: SkipPayload,
): ChatImage | undefined => {
  if (!isChatImageMimeType(mimeType) || skip?.(data) === true) {
    return undefined
  }

  const clean = data.replace(/[\s_-]/g, base64Char)

  return chatImageBytesOf(clean) <= maxChatImageBytes && isBase64(clean)
    ? { data: clean, mimeType }
    : undefined
}

const formatMimeTypes: Record<string, string> = {
  jpeg: 'image/jpeg',
  jpg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  png: 'image/png',
}

const mimeOfFormat = (format: unknown): string | undefined =>
  typeof format === 'string' ? formatMimeTypes[format] : undefined

/** Inline bytes in either shape a provider uses: a data URI, or bare base64 with an optional format. */
const pictureOf = (
  value: unknown,
  format: unknown,
  skip?: SkipPayload,
): ChatImage | undefined => {
  const inline = inlineImageOf(value)

  return inline
    ? accepted(
        inline.mimeType ?? mimeOfFormat(format) ?? imageMimeTypeOf(inline.data),
        inline.data,
        skip,
      )
    : undefined
}

/** A picture the stream carried, and a link it still has to fetch. */
type PictureBatch = { images: ChatImage[]; urls: string[] }

const emptyBatch = (): PictureBatch => ({ images: [], urls: [] })

/** OpenRouter-style chat completions carry generated pictures in an `images` array beside the delta. */
const completionsImages = (chunk: Record<string, unknown>, skip?: SkipPayload): PictureBatch => {
  const batch = emptyBatch()
  const choices = chunk.choices

  if (!Array.isArray(choices)) {
    return batch
  }

  for (const choice of choices) {
    if (!isRecord(choice)) {
      continue
    }

    for (const holder of [choice.delta, choice.message]) {
      if (!isRecord(holder) || !Array.isArray(holder.images)) {
        continue
      }

      for (const entry of holder.images) {
        if (!isRecord(entry)) {
          continue
        }

        const url = isRecord(entry.image_url) ? entry.image_url.url : entry.image_url
        const format = entry.output_format ?? holder.output_format ?? chunk.output_format
        const data = typeof entry.b64_json === 'string' ? entry.b64_json : undefined
        const image = pictureOf(url, format, skip) ?? pictureOf(data, format, skip)

        if (image) {
          batch.images.push(image)
        } else if (typeof url === 'string' && remoteUrlPattern.test(url)) {
          batch.urls.push(url)
        }
      }
    }
  }

  return batch
}

/** The Responses API delivers a finished picture as a base64 `result` on an image call item. */
const responsesImages = (chunk: Record<string, unknown>, skip?: SkipPayload): PictureBatch => {
  const batch = emptyBatch()

  const take = (item: unknown) => {
    if (!isRecord(item) || item.type !== 'image_generation_call') {
      return
    }

    if (typeof item.result === 'string') {
      const image = pictureOf(item.result, item.output_format ?? item.outputFormat, skip)

      if (image) {
        batch.images.push(image)
        return
      }
    }

    const url = item.url

    if (typeof url === 'string' && remoteUrlPattern.test(url)) {
      batch.urls.push(url)
    }
  }

  if (chunk.type === 'response.output_item.done') {
    take(chunk.item)
  }

  if (isRecord(chunk.response) && Array.isArray(chunk.response.output)) {
    chunk.response.output.forEach(take)
  }

  return batch
}

const inlineDataOf = (part: Record<string, unknown>) => {
  if (isRecord(part.inlineData)) {
    return part.inlineData
  }

  if (isRecord(part.inline_data)) {
    return part.inline_data
  }

  return undefined
}

const declaredMimeOf = (raw: Record<string, unknown>) => {
  if (typeof raw.mimeType === 'string') {
    return raw.mimeType
  }

  if (typeof raw.mime_type === 'string') {
    return raw.mime_type
  }

  return undefined
}

/** Gemini streams generated pictures as `inlineData` parts on candidate chunks. */
const googleImages = (chunk: Record<string, unknown>, skip?: SkipPayload): PictureBatch => {
  const batch = emptyBatch()
  const candidates = chunk.candidates

  if (!Array.isArray(candidates)) {
    return batch
  }

  for (const candidate of candidates) {
    if (
      !isRecord(candidate) ||
      !isRecord(candidate.content) ||
      !Array.isArray(candidate.content.parts)
    ) {
      continue
    }

    for (const part of candidate.content.parts) {
      if (!isRecord(part) || part.thought === true) {
        continue
      }

      const raw = inlineDataOf(part)

      if (!raw) {
        continue
      }

      const inline = inlineImageOf(raw.data)

      if (!inline) {
        continue
      }

      const declared = declaredMimeOf(raw)
      const image = accepted(
        declared ?? inline.mimeType ?? imageMimeTypeOf(inline.data),
        inline.data,
        skip,
      )

      if (image) {
        batch.images.push(image)
      }
    }
  }

  return batch
}

type StreamImageExtractor = (chunk: Record<string, unknown>, skip?: SkipPayload) => PictureBatch

/** One extractor per wire format; adding a provider's stream shape only appends a strategy here. */
const streamImageExtractors: readonly StreamImageExtractor[] = [
  completionsImages,
  responsesImages,
  googleImages,
]

/**
 * Whatever the protocol, as accepted pictures and the links still to fetch. The caller dedupes a link
 * itself: a streaming response repeats the same chunk shape for every picture.
 */
export const outputImagesOf = (chunk: unknown, skip?: SkipPayload): PictureBatch => {
  if (!isRecord(chunk)) {
    return emptyBatch()
  }

  const batch = emptyBatch()

  for (const extract of streamImageExtractors) {
    const found = extract(chunk, skip)

    batch.images.push(...found.images)
    batch.urls.push(...found.urls)
  }

  return batch
}

/** A link a provider named instead of bytes; only a web address is fetched. */
export const fetchOutputImage = async (
  url: string,
  options: { fetch?: typeof fetch; signal?: AbortSignal } = {},
): Promise<ChatImage | undefined> => {
  if (!remoteUrlPattern.test(url)) {
    return undefined
  }

  const call = options.fetch ?? fetch
  const response = await call(url, options.signal ? { signal: options.signal } : {})

  if (!response.ok) {
    return undefined
  }

  const declaredLength = Number(response.headers.get('content-length'))

  if (Number.isFinite(declaredLength) && declaredLength > maxChatImageBytes) {
    await response.body?.cancel().catch(() => undefined)

    return undefined
  }

  const buffer = await readCapped(response, maxChatImageBytes)

  if (!buffer) {
    return undefined
  }

  const bytes = buffer.toString('base64')
  const declared = response.headers.get('content-type')?.split(';')[0]?.trim()

  return accepted(declared?.startsWith('image/') ? declared : imageMimeTypeOf(bytes), bytes)
}

/** Reads a body up to `limit` bytes; a stream past it is cancelled instead of buffered whole. */
const readCapped = async (response: Response, limit: number): Promise<Buffer | undefined> => {
  if (!response.body) {
    return undefined
  }

  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let bytes = 0

  try {
    for (;;) {
      const { done, value } = await reader.read()

      if (done) {
        break
      }

      bytes += value.byteLength

      if (bytes > limit) {
        await reader.cancel().catch(() => undefined)

        return undefined
      }

      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }

  return Buffer.concat(chunks)
}

/** What the run needs from a reply's pictures: start the reads, then commit them at the round boundary. */
type OutputImageCollector = {
  /** Starts what a raw chunk named; a link downloads in the background. */
  collect: (chunk: unknown) => void
  /** Waits for this round's links, then hands every kept picture over in stream order. */
  append: (keep: (image: ChatImage) => void) => Promise<void>
  /** An overflow retry replays the response, so this round's pictures are taken back out. */
  dropPending: () => void
  /** Pictures earlier rounds could not keep; read after `append`. */
  readonly dropped: number
}

type OutputSlot = {
  image?: ChatImage
  url?: string
  done?: Promise<void>
  /** A dropped slot's late download must not count. */
  live: boolean
}

/**
 * The pictures of one reply, in the order the stream named them. A link fills its slot when it lands,
 * so reading never holds the token stream; `append` is the one place that waits for it.
 */
export const createOutputImageCollector = (
  options: {
    signal?: AbortSignal
    fetch?: typeof fetch
    /** Called once per run when a link cannot be read. */
    onUnreadable?: () => void
  } = {},
): OutputImageCollector => {
  const slots: OutputSlot[] = []
  const seenImages = new Set<string>()
  // The same keys as `seenImages`, consulted before a repeated payload is decoded and scanned
  const seenPayloads = new Set<string>()
  const seenUrls = new Set<string>()
  let imageCount = 0
  let imageBytes = 0
  let appended = 0
  let dropped = 0
  let roundDropped = 0
  const roundDroppedKeys = new Set<string>()
  let warnedUnreadable = false

  // A Set of full payloads would keep a second copy of every multi-megabyte picture
  const keyOf = (data: string) => `${data.length}:${data.slice(0, 32)}:${data.slice(-32)}`
  const aborted = () => options.signal?.aborted === true
  const unreadable = () => {
    if (warnedUnreadable) {
      return
    }

    warnedUnreadable = true
    options.onUnreadable?.()
  }

  /** Fills a slot with an accepted picture, or counts the one that does not fit. */
  const fill = (slot: OutputSlot, image: ChatImage) => {
    const key = keyOf(image.data)
    const bytes = chatImageBytesOf(image.data)

    if (seenImages.has(key)) {
      return
    }

    if (imageCount >= maxChatOutputImages || imageBytes + bytes > maxChatImagesTotalBytes) {
      roundDropped += 1
      roundDroppedKeys.add(key)
      seenImages.add(key)
      seenPayloads.add(key)
      return
    }

    seenImages.add(key)
    seenPayloads.add(key)
    imageCount += 1
    imageBytes += bytes
    slot.image = image
  }

  const collect = (chunk: unknown) => {
    const found = outputImagesOf(chunk, (data) => seenPayloads.has(keyOf(data)))

    for (const image of found.images) {
      if (seenImages.has(keyOf(image.data))) {
        continue
      }

      const slot: OutputSlot = { live: true }
      fill(slot, image)

      if (slot.image) {
        slots.push(slot)
      }
    }

    for (const url of found.urls) {
      if (seenUrls.has(url)) {
        continue
      }

      seenUrls.add(url)

      const slot: OutputSlot = { live: true, url }
      slots.push(slot)

      slot.done = fetchOutputImage(url, { fetch: options.fetch, signal: options.signal })
        .then((image) => {
          if (!slot.live) {
            return
          }

          if (image) {
            fill(slot, image)
          } else if (!aborted()) {
            unreadable()
          }
        })
        .catch(() => {
          if (slot.live && !aborted()) {
            unreadable()
          }
        })
        .finally(() => {
          slot.done = undefined
        })
    }
  }

  const append = async (keep: (image: ChatImage) => void) => {
    const waiting = slots.slice(appended).flatMap((slot) => (slot.done ? [slot.done] : []))

    await Promise.all(waiting)

    for (const slot of slots.slice(appended)) {
      if (slot.image) {
        keep(slot.image)
      }
    }

    appended = slots.length
    dropped += roundDropped
    roundDropped = 0
    roundDroppedKeys.clear()
  }

  const dropPending = () => {
    for (const slot of slots.splice(appended)) {
      slot.live = false

      if (slot.url) {
        seenUrls.delete(slot.url)
      }

      if (slot.image) {
        seenImages.delete(keyOf(slot.image.data))
        seenPayloads.delete(keyOf(slot.image.data))
        imageCount -= 1
        imageBytes -= chatImageBytesOf(slot.image.data)
      }
    }

    // The retry replays the same response, so the pictures it dropped are considered again
    for (const key of roundDroppedKeys) {
      seenImages.delete(key)
      seenPayloads.delete(key)
    }

    roundDroppedKeys.clear()
    roundDropped = 0
  }

  return {
    collect,
    append,
    dropPending,
    get dropped() {
      return dropped
    },
  }
}
