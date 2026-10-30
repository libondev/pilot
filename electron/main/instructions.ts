import type { NamedRoot } from '../../shared/chat/workspace-roots.js'
import type {
  DiscoveredInstructionFile,
  InstructionFileEntry,
  InstructionFileInfo,
  InstructionTier,
} from '../../shared/settings/instructions.js'
import type { OpenDialogOptions } from 'electron'
import { estimateTextTokens } from '@earendil-works/pi-ai/utils/estimate'
import { BrowserWindow, dialog, ipcMain, shell } from 'electron'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join, sep } from 'node:path'
import { canonicalPath } from '../../shared/chat/workspace-file.js'
import { ipcChannels } from '../../shared/ipc/channels.js'
import {
  parseInstructionFiles,
  workspaceInstructionFile,
} from '../../shared/settings/instructions.js'
import { settingsKeys } from '../../shared/settings/settings-keys.js'
import { readSettings, updateSettings } from '../../shared/settings/settings.js'

/**
 * Instruction files, gathered for one run: the enabled ones the user added — the machine-wide
 * `~/.agents` file among them, because it is added to that list — plus each workspace root's chain
 * of context files, discovered like pi does it. All of them reach the system prompt with their
 * path, so the model can say which file a rule came from and two files that disagree stay
 * distinguishable.
 */
export type InstructionFile = {
  path: string
  content: string
}

/**
 * One context file per directory, most specific name first — pi's candidate order, so a repo that
 * carries both an override and a plain file gets the one meant to win.
 */
const contextFileCandidates = [
  'AGENTS.override.md',
  'AGENTS.md',
  'AGENTS.MD',
  'CLAUDE.md',
  'CLAUDE.MD',
]

/**
 * Where a machine keeps the rules every tool reads, next to the shared `skills` directory. It is a
 * normal entry in the list rather than a hidden one, so its switch and its remove button mean what
 * they look like.
 */
const sharedInstructionPath = (home: string) => join(home, '.agents', workspaceInstructionFile)

/**
 * Offers that file the first time the app runs, so a user who keeps rules in `~/.agents` does not
 * have to find and add it. Only a missing key counts as "never set up": an empty list is a user who
 * removed the row on purpose, and it is not offered again.
 */
export const seedDefaultInstructionFile = () => {
  if (readSettings()[settingsKeys.instructions.files] !== undefined) {
    return
  }

  const path = canonicalPath(sharedInstructionPath(homedir()))

  // Nothing to offer on a machine that does not keep one: a row that is missing from day one would
  // only be noise
  if (!existsSync(path)) {
    return
  }

  updateSettings({ [settingsKeys.instructions.files]: [{ path, enabled: true }] })
}

const readText = (path: string): string | null => {
  try {
    return statSync(path).isFile() ? readFileSync(path, 'utf8') : null
  } catch {
    // A file a row still names may be gone: it is reported as unavailable, never thrown
    return null
  }
}

/** An editor that writes a BOM would otherwise put it in front of the first rule. */
const stripBom = (content: string) => (content.startsWith('\uFEFF') ? content.slice(1) : content)

const contextFileOf = (dir: string): { path: string; content: string } | null => {
  for (const name of contextFileCandidates) {
    const path = join(dir, name)

    if (!existsSync(path)) {
      continue
    }

    try {
      if (!statSync(path).isFile()) {
        continue
      }
    } catch {
      continue
    }

    const content = readText(path)

    if (content !== null) {
      return { path, content: stripBom(content) }
    }
  }

  return null
}

type GitPaths = { repoDir: string; commonGitDir: string }

/**
 * The git layout a worktree check needs, found by walking up: a linked worktree's `.git` is a file
 * pointing at a git dir that carries `commondir`, an ordinary repo's is the directory itself.
 */
const findGitPaths = (dir: string): GitPaths | null => {
  let current = dir

  while (true) {
    const gitPath = join(current, '.git')

    if (existsSync(gitPath)) {
      try {
        const stat = statSync(gitPath)

        if (stat.isFile()) {
          const content = readFileSync(gitPath, 'utf8').trim()

          if (!content.startsWith('gitdir: ')) {
            return null
          }

          const gitDir = join(current, content.slice(8).trim())

          if (!existsSync(join(gitDir, 'HEAD'))) {
            return null
          }

          const commonDirPath = join(gitDir, 'commondir')

          return {
            repoDir: current,
            commonGitDir: existsSync(commonDirPath)
              ? join(gitDir, readFileSync(commonDirPath, 'utf8').trim())
              : gitDir,
          }
        }

        if (stat.isDirectory()) {
          if (!existsSync(join(gitPath, 'HEAD'))) {
            return null
          }

          return { repoDir: current, commonGitDir: gitPath }
        }
      } catch {
        return null
      }
    }

    const parent = dirname(current)

    if (parent === current) {
      return null
    }

    current = parent
  }
}

/**
 * The path in the main repo a worktree's context file shadows: a worktree that symlinks its
 * AGENTS.md to the main repo's file would otherwise have the same rules injected twice, once per
 * chain. False for an ordinary repo (the two roots coincide) and for a sibling worktree, whose main
 * repo is not an ancestor.
 */
const shadowedContextFile = (root: string): string | undefined => {
  const gitPaths = findGitPaths(root)

  if (!gitPaths) {
    return undefined
  }

  const commonGitDir = canonicalPath(gitPaths.commonGitDir)
  const worktreeRoot = canonicalPath(gitPaths.repoDir)
  const mainRepoRoot = dirname(commonGitDir)

  if (!worktreeRoot.startsWith(`${mainRepoRoot}${sep}`)) {
    return undefined
  }

  if (canonicalPath(join(mainRepoRoot, '.git')) !== commonGitDir) {
    return undefined
  }

  const worktreeFile = contextFileOf(worktreeRoot)

  return worktreeFile ? join(mainRepoRoot, basename(worktreeFile.path)) : undefined
}

/**
 * One root's chain, weakest first: the topmost ancestor that keeps a context file down to the
 * root's own, so a file later in the prompt can override the rules of the ones before it.
 */
const rootChain = (root: string): { path: string; content: string; tier: InstructionTier }[] => {
  const shadowed = shadowedContextFile(root)
  const chain: { path: string; content: string; tier: InstructionTier }[] = []
  let current = root

  while (true) {
    const file = contextFileOf(current)

    // Compare the directory's real path, not the file's: a worktree AGENTS.md that symlinks to the
    // main repo's file resolves to the shadowed path itself
    const isShadowed =
      shadowed !== undefined &&
      file !== null &&
      join(canonicalPath(current), basename(file.path)) === shadowed

    if (file && !isShadowed) {
      // Unshift, so the walk that goes upwards still produces a top-down chain
      chain.unshift({
        path: file.path,
        content: file.content,
        tier: current === root ? 'root' : 'ancestor',
      })
    }

    const parent = dirname(current)

    if (parent === current) {
      return chain
    }

    current = parent
  }
}

/** The list as stored. A run only pays for the enabled ones, the settings page for all of them. */
const instructionEntries = (): InstructionFileEntry[] =>
  parseInstructionFiles(readSettings()[settingsKeys.instructions.files])

/**
 * The files a run of this workspace uses, deduplicated by their real path: a file added by hand that
 * happens to be a root's AGENTS.md is injected once, and an ancestor two roots share is not
 * repeated. Order is the user's list first, then each root's chain weakest to strongest, so a
 * workspace file can override a global rule by coming later in the prompt.
 */
export const instructionFiles = (roots: readonly NamedRoot[]): InstructionFile[] => {
  const files: InstructionFile[] = []
  const seen = new Set<string>()

  const add = (file: { path: string; content: string }) => {
    const path = canonicalPath(file.path)

    if (seen.has(path)) {
      return
    }

    seen.add(path)
    files.push({ path, content: file.content })
  }

  for (const entry of instructionEntries()) {
    if (entry.enabled) {
      const content = readText(entry.path)

      if (content !== null) {
        add({ path: entry.path, content: stripBom(content) })
      }
    }
  }

  for (const root of roots) {
    for (const file of rootChain(root.path)) {
      add(file)
    }
  }

  return files
}

/**
 * The chain the settings page shows: what this workspace picks up on its own, weakest first. Dedup
 * mirrors `instructionFiles`, so a file the user listed is not shown twice and an ancestor two
 * roots share appears once, at its first chance.
 */
export const discoveredInstructionFiles = (
  roots: readonly NamedRoot[],
): DiscoveredInstructionFile[] => {
  const seen = new Set<string>()
  const rows: DiscoveredInstructionFile[] = []

  for (const root of roots) {
    for (const file of rootChain(root.path)) {
      const path = canonicalPath(file.path)

      if (seen.has(path)) {
        continue
      }

      seen.add(path)
      rows.push({
        path,
        name: basename(path),
        tier: file.tier,
        available: existsSync(path),
      })
    }
  }

  return rows
}

/** What the settings page shows per row, including a file that no longer exists. */
const inspectInstructionFiles = (paths: readonly string[]): InstructionFileInfo[] =>
  paths.map((path) => {
    const content = readText(path)

    return {
      path,
      name: basename(path),
      bytes: content === null ? 0 : Buffer.byteLength(content, 'utf8'),
      tokens: content === null ? 0 : estimateTextTokens(content),
      available: content !== null,
    }
  })

const pickInstructionFiles = async (): Promise<string[]> => {
  const options: OpenDialogOptions = {
    properties: ['openFile', 'multiSelections'],
    filters: [{ name: 'Markdown', extensions: ['md', 'markdown', 'mdx'] }],
  }
  const parent = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
  const picked = parent
    ? await dialog.showOpenDialog(parent, options)
    : await dialog.showOpenDialog(options)

  // Canonical, so the list holds one spelling per file and adding the same one twice is a no-op
  return picked.canceled ? [] : picked.filePaths.map(canonicalPath)
}

export const registerInstructions = () => {
  // Before the window opens, so the settings page lists the file from its first render
  seedDefaultInstructionFile()

  ipcMain.handle(ipcChannels.instructions.pick, () => pickInstructionFiles())
  ipcMain.handle(ipcChannels.instructions.inspect, (_event, paths: unknown) =>
    inspectInstructionFiles(
      Array.isArray(paths)
        ? paths.filter((entry): entry is string => typeof entry === 'string')
        : [],
    ),
  )

  // A file the row names may be gone; showing the folder unselected is still the useful reaction
  ipcMain.handle(ipcChannels.instructions.reveal, (_event, path: unknown) => {
    if (typeof path === 'string' && path) {
      shell.showItemInFolder(path)
    }
  })

  ipcMain.handle(ipcChannels.instructions.discovered, (_event, roots: unknown) =>
    discoveredInstructionFiles(
      Array.isArray(roots)
        ? roots
            .filter((entry): entry is string => typeof entry === 'string' && entry !== '')
            .map((path) => ({ label: basename(path), path }))
        : [],
    ),
  )
}
