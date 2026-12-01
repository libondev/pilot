import type { NamedRoot } from '../../../shared/chat/workspace-roots.js'
import { existsSync } from 'node:fs'
import { isAbsolute, relative, resolve } from 'node:path'
import { isWindows } from '../../../shared/platform.js'

/** Where a path the model sent ended up, and what to tell it about that. */
export type ResolvedPath = {
  /** The absolute path a tool should read, search or write. */
  path: string
  /**
   * The workspace path of it, for the tool result, when the model did not name a folder itself: a
   * bare `src/index.ts` otherwise lands in one of several folders with nothing in the result saying
   * which one.
   */
  note: string | null
}

/**
 * A path as Git Bash writes it — `/e/dir/file`, or `/cygdrive/e/dir/file` — as Windows means it.
 * Only a one-letter first segment is a drive, so `/tmp` and `/usr` stay where they are.
 */
export const gitBashDrivePath = (value: string) => {
  const match = /^\/(?:cygdrive\/)?([a-zA-Z])(?=\/|$)/.exec(value)

  if (!match) {
    return null
  }

  const rest = value.slice(match[0].length).replaceAll('/', '\\')

  return `${match[1].toUpperCase()}:${rest || '\\'}`
}

/** Whether `path` sits inside `root`, which decides what `note` can say about it. */
export const isInside = (root: string, path: string) => {
  const rest = relative(root, path)

  return rest === '' || (!rest.startsWith('..') && !isAbsolute(rest))
}

/**
 * A path the model sent, resolved to an absolute one against the run's folders.
 *
 * The tools themselves know a single directory, so this is what makes a `.code-workspace` behave like
 * one folder with the projects inside it: `frontend/src/app.ts` reaches the folder labelled
 * `frontend`, and a path with no label is relative to the primary folder first, then to whichever
 * other folder actually holds it. Labels are tried first, so a leading name always means the folder
 * it names and never a directory that happens to share the name.
 */
export const createPathResolver =
  (roots: readonly NamedRoot[]) =>
  (input: string): ResolvedPath => {
    const value = input.trim()
    const primary = roots[0]
    // Absolute paths, the home shorthand and a labelled path all say where they point
    const known = (path: string): ResolvedPath => ({ path, note: null })

    if (!value || value === '.') {
      return known(primary?.path ?? process.cwd())
    }

    // Git Bash writes /e/dir where Windows means E:\dir; a folder really named `e` is the rarer
    // reading, and the drive check settles it.
    if (isWindows) {
      const drive = gitBashDrivePath(value)

      if (drive && existsSync(drive.slice(0, 3))) {
        return known(drive)
      }
    }

    if (isAbsolute(value) || /^~([\\/]|$)/.test(value)) {
      return known(input)
    }

    const [head, ...rest] = value.split(/[\\/]+/)
    const named = roots.find((root) => root.label.toLowerCase() === head.toLowerCase())

    if (named) {
      return known(rest.length ? resolve(named.path, ...rest) : named.path)
    }

    // A bare path: the primary folder first, then whichever other folder actually holds it
    const candidates = roots.map((root) => resolve(root.path, value))
    const hit = candidates.find((candidate) => existsSync(candidate)) ?? candidates[0] ?? value

    if (roots.length < 2) {
      return known(hit)
    }

    // Several folders: the result has to say which one, so the model can tell a wrong guess from a
    // right one instead of silently editing the project it did not mean
    const root = roots.find((entry) => isInside(entry.path, hit))
    const path = root ? relative(root.path, hit).split(/[\\/]/).join('/') : null

    return {
      path: hit,
      note: root ? `[${path ? `${root.label}/${path}` : root.label}]` : null,
    }
  }
