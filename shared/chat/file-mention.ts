/**
 * A path an `@` mention can name. `path` is what the model receives: absolute, `/` separated, the
 * form a dropped file takes. `display` is what the dropdown shows: relative to its folder,
 * label-prefixed when the workspace holds several. The main process decides both.
 *
 * A folder is an entry too: `dir` is set, both spellings end with `/`, and mentioning it points the
 * model at the directory.
 */
export type MentionFile = {
  path: string
  display: string
  name: string
  dir: boolean
}
