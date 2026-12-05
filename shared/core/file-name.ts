import { pathSegmentsOf } from './path-text.js'

/** The last path segment, for a label; both separator families count. A trailing separator names
 * the folder before it, not an empty name. */
export const fileNameOf = (path: string) => pathSegmentsOf(path).pop() ?? path
