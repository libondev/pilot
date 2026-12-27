import type { OpenDialogOptions } from 'electron'
import { BrowserWindow, dialog } from 'electron'
import { canonicalPath } from '../../shared/chat/workspace-file.js'

/**
 * A file or folder picker. The focused window is the parent, so macOS shows the sheet attached to it,
 * and the paths come back canonical: one spelling per source makes adding it twice a no-op.
 */
export const pickPaths = async (options: OpenDialogOptions): Promise<string[]> => {
  const parent = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
  const picked = parent
    ? await dialog.showOpenDialog(parent, options)
    : await dialog.showOpenDialog(options)

  return picked.canceled ? [] : picked.filePaths.map(canonicalPath)
}

/** Where a file should be written; null when the dialog was closed without an answer. */
export const pickSavePath = async (
  defaultPath: string,
  filters: { name: string; extensions: string[] }[],
): Promise<string | null> => {
  const parent = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
  const options = { defaultPath, filters }
  const picked = parent
    ? await dialog.showSaveDialog(parent, options)
    : await dialog.showSaveDialog(options)

  return picked.canceled || !picked.filePath ? null : picked.filePath
}

/**
 * A Markdown source: a folder to scan, or the files themselves. Instructions take no folder and also
 * accept `.mdx`, so the caller says what its list holds.
 */
export const pickMarkdownSources = ({
  directories = true,
  extensions = ['md'],
}: {
  directories?: boolean
  extensions?: string[]
} = {}) =>
  pickPaths({
    properties: directories
      ? ['openFile', 'openDirectory', 'multiSelections']
      : ['openFile', 'multiSelections'],
    filters: [{ name: 'Markdown', extensions }],
  })

/** Skill folders only, many at once: a skill is its own folder, so a picked folder is one skill. */
export const pickSkillFolders = () =>
  pickPaths({ properties: ['openDirectory', 'multiSelections'] })
