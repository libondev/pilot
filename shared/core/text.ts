const isHighSurrogate = (code: number) => code >= 0xd800 && code <= 0xdbff
const isLowSurrogate = (code: number) => code >= 0xdc00 && code <= 0xdfff

/** Counts Unicode code points without allocating a character array. */
export const codePointLength = (value: string): number => {
  let count = 0

  for (let i = 0; i < value.length; i += 1) {
    if (
      isHighSurrogate(value.charCodeAt(i)) &&
      i + 1 < value.length &&
      isLowSurrogate(value.charCodeAt(i + 1))
    ) {
      i += 1
    }

    count += 1
  }

  return count
}

/** Slices the first `max` code points in O(max) without allocating an array of characters. */
export const sliceCodePointsHead = (value: string, max: number): string => {
  if (max <= 0 || value.length === 0) {
    return ''
  }

  let count = 0
  let i = 0

  while (i < value.length && count < max) {
    if (
      isHighSurrogate(value.charCodeAt(i)) &&
      i + 1 < value.length &&
      isLowSurrogate(value.charCodeAt(i + 1))
    ) {
      i += 2
    } else {
      i += 1
    }

    count += 1
  }

  return i >= value.length ? value : value.slice(0, i)
}

/** Slices the last `max` code points in O(max) without allocating an array of characters. */
export const sliceCodePointsTail = (value: string, max: number): string => {
  if (max <= 0 || value.length === 0) {
    return ''
  }

  let count = 0
  let i = value.length

  while (i > 0 && count < max) {
    if (
      i >= 2 &&
      isLowSurrogate(value.charCodeAt(i - 1)) &&
      isHighSurrogate(value.charCodeAt(i - 2))
    ) {
      i -= 2
    } else {
      i -= 1
    }

    count += 1
  }

  return i <= 0 ? value : value.slice(i)
}

/** Cuts at a code-point boundary, keeping an O(1) fast path when UTF-16 length is already within `max`. */
export const truncateText = (value: string, max: number) => {
  if (value.length <= max) {
    return value
  }

  return sliceCodePointsHead(value, max)
}

/** Keeps both ends of an oversized string at code-point boundaries without splitting into an array. */
export const capMiddleText = (
  value: string,
  limit: number,
  headCount: number,
  formatGap: (removed: number) => string,
) => {
  if (value.length <= limit) {
    return value
  }

  const total = codePointLength(value)

  if (total <= limit) {
    return value
  }

  const tailCount = limit - headCount

  return [
    sliceCodePointsHead(value, headCount),
    formatGap(total - limit),
    sliceCodePointsTail(value, tailCount),
  ].join('\n\n')
}

const byteUnits = ['B', 'KB', 'MB', 'GB', 'TB'] as const

export const formatByteSize = (bytes: number): string => {
  let value = Math.max(0, bytes)
  let unit = 0

  while (value >= 1024 && unit < byteUnits.length - 1) {
    value /= 1024
    unit += 1
  }

  const shown = unit === 0 || value >= 10 ? Math.round(value) : Number(value.toFixed(1))

  return `${shown} ${byteUnits[unit]}`
}
