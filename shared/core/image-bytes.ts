import type { ChatImageMimeType } from '../chat/chat.js'

/** Strict magic-byte check for local files; returns undefined when bytes are not a supported image. */
export const detectImageMimeType = (bytes: Uint8Array): ChatImageMimeType | undefined => {
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return 'image/png'
  }

  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg'
  }

  if (
    bytes.length >= 6 &&
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x38 &&
    (bytes[4] === 0x37 || bytes[4] === 0x39) &&
    bytes[5] === 0x61
  ) {
    return 'image/gif'
  }

  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return 'image/webp'
  }

  return undefined
}

/** The type the bytes carry at their head, which is all an endpoint that omits one leaves to read. */
export const imageMimeTypeOf = (base64: string): string => {
  if (base64.startsWith('/9j/')) {
    return 'image/jpeg'
  }

  if (base64.startsWith('UklGR')) {
    return 'image/webp'
  }

  return base64.startsWith('R0lGOD') ? 'image/gif' : 'image/png'
}

type InlineImage = { mimeType?: string; data: string }

/** Scans the payload once in place; a multi-megabyte picture is tested on every repeated chunk. */
export const isBase64 = (value: string) => {
  let end = value.length

  while (end > 0 && value.charCodeAt(end - 1) === 61) {
    end -= 1
  }

  if (end === 0 || value.length - end > 2) {
    return false
  }

  for (let at = 0; at < end; at += 1) {
    const code = value.charCodeAt(at)
    const alphabet =
      (code >= 65 && code <= 90) ||
      (code >= 97 && code <= 122) ||
      (code >= 48 && code <= 57) ||
      code === 43 ||
      code === 47

    if (!alphabet) {
      return false
    }
  }

  return true
}

/** Inline bytes in either shape a provider uses: a data URI, or bare base64 wrapped in whitespace. */
export const inlineImageOf = (value: unknown): InlineImage | undefined => {
  if (typeof value !== 'string' || !value) {
    return undefined
  }

  const match = /^data:([^;,]+);base64,([\s\S]+)$/.exec(value)
  const data = (match?.[2] ?? value).replace(/\s/g, '')

  if (!data) {
    return undefined
  }

  return { ...(match ? { mimeType: match[1] } : {}), data }
}
