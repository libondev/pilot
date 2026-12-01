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

export type InlineImage = { mimeType?: string; data: string }

/** Inline bytes in either shape a provider uses: a data URI, or bare base64 wrapped in whitespace. */
export const inlineImageOf = (value: unknown): InlineImage | undefined => {
  if (typeof value !== 'string' || !value) {
    return undefined
  }

  const match = /^data:([^;,]+);base64,([\s\S]+)$/.exec(value)
  const data = (match?.[2] ?? value).replace(/\s/g, '')

  return data ? { ...(match ? { mimeType: match[1] } : {}), data } : undefined
}
