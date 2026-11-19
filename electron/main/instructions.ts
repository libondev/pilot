import type { NamedRoot } from '../../shared/chat/workspace-roots.js'
import type {
  DiscoveredInstructionFile,
  InstructionChain,
  InstructionFileInfo,
  InstructionTier,
} from '../../shared/settings/instructions.js'
import type { PathSourceEntry } from '../../shared/settings/path-source.js'
import type { SettingsWorkspace } from '../../shared/settings/workspaces.js'
import { estimateTextTokens } from '@earendil-works/pi-ai/utils/estimate'
import { ipcMain, shell } from 'electron'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join, sep } from 'node:path'
import { canonicalPath } from '../../shared/chat/workspace-file.js'
import { ipcChannels } from '../../shared/ipc/channels.js'
import { workspaceInstructionFile } from '../../shared/settings/instructions.js'
import { settingsKeys } from '../../shared/settings/settings-keys.js'
import { readSettingsOr, updateSettings } from '../../shared/settings/settings.js'
import { parseSettingsWorkspaces } from '../../shared/settings/workspaces.js'
import { pickMarkdownSources } from './dialogs.js'
import { emitHookEvent } from './hooks/emit.js'
import { pathSourceEntries } from './path-sources.js'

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
  /** Which priority tier the prompt puts the file in: a user-added source or a discovered workspace chain. */
  scope: 'user' | 'workspace'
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
  if (readSettingsOr()[settingsKeys.instructions.files] !== undefined) {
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
const instructionEntries = (): PathSourceEntry[] =>
  pathSourceEntries(settingsKeys.instructions.files)

/**
 * The files a run of this workspace uses, deduplicated by their real path: a file added by hand that
 * happens to be a root's AGENTS.md is injected once, and an ancestor two roots share is not
 * repeated. Order is the user's list first, then each root's chain weakest to strongest, so a
 * workspace file can override a global rule by coming later in the prompt.
 */
const announcedInstructions = new Set<string>()

export const instructionFiles = (roots: readonly NamedRoot[]): InstructionFile[] => {
  const files: InstructionFile[] = []
  const seen = new Set<string>()

  const add = (file: { path: string; content: string }, scope: InstructionFile['scope']) => {
    const path = canonicalPath(file.path)

    if (seen.has(path)) {
      return
    }

    seen.add(path)
    files.push({ path, content: file.content, scope })
  }

  for (const entry of instructionEntries()) {
    if (entry.enabled) {
      const content = readText(entry.path)

      if (content !== null) {
        add({ path: entry.path, content: stripBom(content) }, 'user')
      }
    }
  }

  for (const root of roots) {
    for (const file of rootChain(root.path)) {
      add(file, 'workspace')
    }
  }

  for (const file of files) {
    if (!announcedInstructions.has(file.path)) {
      announcedInstructions.add(file.path)
      emitHookEvent('InstructionsLoaded', {
        hook_event_name: 'InstructionsLoaded',
        load_reason: 'session_start',
        file_path: file.path,
        scope: file.scope,
      })
    }
  }

  return files
}

/**
 * One workspace's chain, weakest first. Dedup mirrors `instructionFiles`, so a file the user listed
 * is not shown twice and an ancestor two roots share appears once, at its first chance.
 */
const workspaceChain = (roots: readonly NamedRoot[]): DiscoveredInstructionFile[] => {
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

/**
 * The chains the settings page shows, one per saved workspace: which files a conversation in that
 * workspace picks up without them being added. Listing all of them keeps the page the same whichever
 * workspace the window was opened from. A workspace with nothing of its own is left out, so it does
 * not get a heading over an empty card.
 */
export const discoveredInstructionFiles = (
  workspaces: readonly SettingsWorkspace[],
): InstructionChain[] =>
  workspaces.flatMap((workspace) => {
    const files = workspaceChain(workspace.roots.map((path) => ({ label: basename(path), path })))

    return files.length ? [{ workspace: { id: workspace.id, name: workspace.name }, files }] : []
  })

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

const pickInstructionFiles = () =>
  pickMarkdownSources({ directories: false, extensions: ['md', 'markdown', 'mdx'] })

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

  ipcMain.handle(ipcChannels.instructions.discovered, (_event, workspaces: unknown) =>
    discoveredInstructionFiles(parseSettingsWorkspaces(workspaces)),
  )
}
