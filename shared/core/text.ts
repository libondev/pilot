/** Cuts at a code-point boundary, so a cut never splits an emoji or a CJK character. */
export const truncateText = (value: string, max: number) => {
  const chars = Array.from(value)

  return chars.length > max ? chars.slice(0, max).join('') : value
}

const byteUnits = ['B', 'KB', 'MB', 'GB', 'TB'] as const

/** A compact file size: whole bytes, then one decimal until the number is wide enough to round. */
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
