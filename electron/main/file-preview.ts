import type { FilePreviewResult } from '../../shared/files/file-preview.js'
import { ipcMain, shell } from 'electron'
import { open, readFile, stat } from 'node:fs/promises'
import { basename } from 'node:path'
import { ipcChannels } from '../../shared/ipc/channels.js'
import { pickPaths } from './dialogs.js'

// A preview is read by a person, not indexed: past this the panel says so and shows the head
const MAX_BYTES = 512 * 1024

const MISSING: FilePreviewResult = { ok: false, reason: 'missing' }

const readHead = async (path: string, size: number) => {
  if (size <= MAX_BYTES) {
    return readFile(path)
  }

  const handle = await open(path, 'r')

  try {
    const buffer = Buffer.alloc(MAX_BYTES)
    const { bytesRead } = await handle.read(buffer, 0, MAX_BYTES, 0)

    return buffer.subarray(0, bytesRead)
  } finally {
    await handle.close()
  }
}

const previewOf = async (path: string): Promise<FilePreviewResult> => {
  try {
    const info = await stat(path)

    if (info.isDirectory()) {
      return { ok: false, reason: 'directory' }
    }

    const head = await readHead(path, info.size)
    // A NUL in the head is the same test `file` uses: those bytes have no text to draw
    const binary = head.includes(0)

    return {
      ok: true,
      preview: {
        path,
        name: basename(path),
        text: binary ? '' : head.toString('utf8'),
        size: info.size,
        truncated: info.size > MAX_BYTES,
        binary,
      },
    }
  } catch (cause) {
    const code = (cause as NodeJS.ErrnoException).code

    return { ok: false, reason: code === 'ENOENT' ? 'missing' : 'unreadable' }
  }
}

export const registerFilePreview = () => {
  ipcMain.handle(ipcChannels.files.read, (_event, path: unknown) =>
    typeof path === 'string' && path ? previewOf(path) : MISSING,
  )

  ipcMain.handle(ipcChannels.files.reveal, (_event, path: unknown) => {
    if (typeof path === 'string' && path) {
      shell.showItemInFolder(path)
    }
  })

  ipcMain.handle(ipcChannels.files.pick, async () => {
    const [path] = await pickPaths({ properties: ['openFile'] })

    return path ?? ''
  })

  ipcMain.handle(ipcChannels.files.pickMany, () =>
    pickPaths({ properties: ['openFile', 'multiSelections'] }),
  )
}
