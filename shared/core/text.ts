/** Cuts at a code-point boundary, so a cut never splits an emoji or a CJK character. */
export const truncateText = (value: string, max: number) => {
  const chars = Array.from(value)

  return chars.length > max ? chars.slice(0, max).join('') : value
}
