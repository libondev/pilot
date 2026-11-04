/**
 * The last segment of a path, for a label. Both separator families count, because a stored path may
 * have been typed by hand on either platform and the renderer has no `node:path` to ask.
 */
export const fileNameOf = (path: string) => path.split(/[\\/]/).pop() || path
