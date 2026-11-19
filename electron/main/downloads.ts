import { ClipboardItem, app, clipboard, session } from 'electron'
import { existsSync, mkdirSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'
import { readMessageImage } from '../../shared/chat/chat-store.js'
import { chatImageExtensionOf } from '../../shared/chat/chat.js'
import { pickSavePath } from './dialogs.js'

/**
 * Everything that leaves the app as a file: the folder a generated one lands in, the download
 * Chromium would otherwise save without an extension, and the one picture of a conversation the user
 * asks to keep. A browser's downloads live in the browser process; here that is the main process.
 */

/** The folder a generated page or report lands in out of the box. */
export const downloadsDir = () => {
  try {
    return app.getPath('downloads')
  } catch {
    return homedir()
  }
}

/** A blob built from a data URL carries no name for Chromium to save, so its type has to name it. */
const extensionOfMime: Record<string, string> = {
  ...chatImageExtensionOf,
  'image/svg+xml': 'svg',
  'application/pdf': 'pdf',
  'text/markdown': 'md',
  'text/plain': 'txt',
  'application/json': 'json',
}

/** Chromium counts `image (1)` upward by itself only while it owns the path, which it no longer does. */
const uniquePath = (target: string) => {
  if (!existsSync(target)) {
    return target
  }

  const extension = path.extname(target)
  const base = path.basename(target, extension)
  const dir = path.dirname(target)

  for (let count = 1; ; count += 1) {
    const candidate = path.join(dir, `${base} (${count})${extension}`)

    if (!existsSync(candidate)) {
      return candidate
    }
  }
}

export const registerDownloads = () => {
  session.defaultSession.on('will-download', (_event, item) => {
    const name = item.getFilename()

    // A name that already carries an extension is a file the page named properly: leave it alone
    if (path.extname(name)) {
      return
    }

    const extension = extensionOfMime[item.getMimeType()]

    if (!extension) {
      return
    }

    const dir = downloadsDir()
    mkdirSync(dir, { recursive: true })

    item.setSavePath(uniquePath(path.join(dir, `${name}.${extension}`)))
  })
}

const pictureOf = (messageId: string, partId: string) => {
  const image = readMessageImage(messageId, partId)
  const extension = image ? extensionOfMime[image.mimeType] : undefined

  return image && extension
    ? { type: image.mimeType, extension, buffer: Buffer.from(image.data, 'base64') }
    : undefined
}

/** Writes one picture where the user asks; false when it is gone or the dialog was closed. */
export const saveChatImage = async (messageId: string, partId: string): Promise<boolean> => {
  const picture = pictureOf(messageId, partId)

  if (!picture) {
    return false
  }

  const file = await pickSavePath(`pilot-${Date.now()}.${picture.extension}`, [
    { name: 'Image', extensions: [picture.extension] },
  ])

  if (!file) {
    return false
  }

  await writeFile(file, picture.buffer)

  return true
}

/** Puts one picture on the clipboard, which is what "paste it somewhere else" starts with. */
export const copyChatImage = async (messageId: string, partId: string): Promise<boolean> => {
  const picture = pictureOf(messageId, partId)

  if (!picture) {
    return false
  }

  await clipboard.write([new ClipboardItem({ [picture.type]: new Blob([picture.buffer]) })])

  return true
}
