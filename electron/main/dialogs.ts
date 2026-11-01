import type { OpenDialogOptions } from 'electron'
import { BrowserWindow, dialog } from 'electron'
import { canonicalPath } from '../../shared/chat/workspace-file.js'

/**
 * A file or folder picker. The focused window is the parent, so macOS shows the sheet attached to it,
 * and the paths come back canonical: a stored list holding one spelling per source is what makes
 * adding the same one twice a no-op rather than a duplicate row.
 */
export const pickPaths = async (options: OpenDialogOptions): Promise<string[]> => {
  const parent = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
  const picked = parent
    ? await dialog.showOpenDialog(parent, options)
    : await dialog.showOpenDialog(options)

  return picked.canceled ? [] : picked.filePaths.map(canonicalPath)
}
