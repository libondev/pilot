/**
 * A path an `@` mention can name. `path` is what the model receives: relative to the primary folder,
 * or started with a folder's label when the workspace holds several — the same rule the tools use,
 * so a mention resolves to the file the model would have found on its own.
 *
 * A folder is an entry too: `dir` is set, `path` ends with `/`, and mentioning it points the model
 * at the directory rather than at one file.
 */
export type MentionFile = {
  path: string
  name: string
  dir: boolean
}
