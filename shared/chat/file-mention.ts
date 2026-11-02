/**
 * A path an `@` mention can name, in the two spellings the two audiences need. `path` is what the
 * model receives: absolute, with `/` separators, the same form a dropped file gets. `display` is
 * what the dropdown shows: relative to its folder, label-prefixed when the workspace holds several.
 * The main process decides both, so the renderer never has to parse a path.
 *
 * A folder is an entry too: `dir` is set, both spellings end with `/`, and mentioning it points the
 * model at the directory rather than at one file.
 */
export type MentionFile = {
  path: string
  display: string
  name: string
  dir: boolean
}
