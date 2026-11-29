/** The last path segment, for a label; both separator families count. */
export const fileNameOf = (path: string) => path.split(/[\\/]/).pop() || path
