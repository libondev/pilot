/** The last path segment, for a label; both separator families count. A trailing separator names
 * the folder before it, not an empty name. */
export const fileNameOf = (path: string) =>
  path
    .split(/[\\/]+/)
    .filter(Boolean)
    .pop() ?? path
