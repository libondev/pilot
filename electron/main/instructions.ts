import type { NamedRoot } from '../../shared/chat/workspace-roots.js'
import type {
  InstructionFileEntry,
  InstructionFileInfo,
} from '../../shared/settings/instructions.js'
import type { OpenDialogOptions } from 'electron'
import { estimateTextTokens } from '@earendil-works/pi-ai/utils/estimate'
import { BrowserWindow, dialog, ipcMain, shell } from 'electron'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'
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
 * `~/.agents` file among them, because it is added to that list — plus each workspace root's own
 * AGENTS.md. All of them reach the system prompt with their path, so the model can say which file a
 * rule came from and two files that disagree stay distinguishable.
 */
export type InstructionFile = {
  path: string
  content: string
}

/** Another casing of the same name is a real file on a case-sensitive filesystem. */
const rootFileNames = [workspaceInstructionFile, 'agents.md']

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
export const seedDefaultInstructionFile = (home = homedir()) => {
  if (readSettings()[settingsKeys.instructions.files] !== undefined) {
    return
  }

  const path = canonicalPath(sharedInstructionPath(home))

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

/** The list as stored. A run only pays for the enabled ones, the settings page for all of them. */
export const instructionEntries = (): InstructionFileEntry[] =>
  parseInstructionFiles(readSettings()[settingsKeys.instructions.files])

/**
 * The files a run of this workspace uses, deduplicated by their real path: a file added by hand that
 * happens to be a root's AGENTS.md is injected once, and a nested root's file that a parent root
 * already contributed is not repeated. Order is the user's list first, then the roots, so a
 * workspace file can override a global rule by coming later in the prompt.
 */
export const instructionFiles = (roots: readonly NamedRoot[]): InstructionFile[] => {
  const files: InstructionFile[] = []
  const seen = new Set<string>()

  const add = (target: string) => {
    const path = canonicalPath(target)

    if (seen.has(path)) {
      return
    }

    const content = readText(path)

    if (content === null) {
      return
    }

    seen.add(path)
    files.push({ path, content })
  }

  for (const entry of instructionEntries()) {
    if (entry.enabled) {
      add(entry.path)
    }
  }

  for (const root of roots) {
    for (const name of rootFileNames) {
      const candidate = join(root.path, name)

      if (existsSync(candidate)) {
        add(candidate)
        break
      }
    }
  }

  return files
}

/** What the settings page shows per row, including a file that no longer exists. */
export const inspectInstructionFiles = (paths: readonly string[]): InstructionFileInfo[] =>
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
}
