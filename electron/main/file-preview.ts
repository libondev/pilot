import type { FilePreviewResult } from '../../shared/files/file-preview.js'
import { fetchOutputImage } from './chat-output-images.js'
import { ipcMain, net, protocol, shell } from 'electron'
import { randomUUID } from 'node:crypto'
import { open, readFile, stat } from 'node:fs/promises'
import { basename } from 'node:path'
import { pathToFileURL } from 'node:url'
import { ipcChannels } from '../../shared/ipc/channels.js'
import { pickPaths } from './dialogs.js'

// A preview is read by a person, not indexed: past this the panel says so and shows the head
const MAX_BYTES = 512 * 1024

// Only files the preview IPC explicitly authorized can be streamed through this scheme, so an
// untrusted frame or XSS payload cannot read arbitrary paths from disk.
export const previewScheme = 'pilot-preview'
const previewHost = 'pdf'
const maxTokens = 64

const MISSING: FilePreviewResult = { ok: false, reason: 'missing' }

const authorizedPdfs = new Map<string, string>()

const isPdfBytes = (head: Buffer) =>
  head.length >= 5 &&
  head[0] === 0x25 &&
  head[1] === 0x50 &&
  head[2] === 0x44 &&
  head[3] === 0x46 &&
  head[4] === 0x2d

const grantPdfUrl = (path: string) => {
  const token = randomUUID()

  authorizedPdfs.set(token, path)

  if (authorizedPdfs.size > maxTokens) {
    const oldest = authorizedPdfs.keys().next().value

    if (oldest !== undefined) {
      authorizedPdfs.delete(oldest)
    }
  }

  return `${previewScheme}://${previewHost}/${token}/${encodeURIComponent(basename(path))}`
}

const servePdf = async (request: Request): Promise<Response> => {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response(null, { status: 405 })
  }

  let token = ''

  try {
    const url = new URL(request.url)

    if (url.hostname !== previewHost) {
      return new Response(null, { status: 404 })
    }

    token = url.pathname.split('/').filter(Boolean)[0] ?? ''
  } catch {
    return new Response(null, { status: 400 })
  }

  const filePath = authorizedPdfs.get(token)

  if (!filePath) {
    return new Response(null, { status: 404 })
  }

  try {
    const response = await net.fetch(pathToFileURL(filePath).href, {
      method: request.method,
      headers: request.headers,
    })
    const headers = new Headers(response.headers)

    headers.set('content-type', 'application/pdf')
    headers.set('content-disposition', 'inline')

    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    })
  } catch {
    return new Response(null, { status: 404 })
  }
}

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

    if (isPdfBytes(head)) {
      return {
        ok: true,
        preview: {
          path,
          name: basename(path),
          text: '',
          size: info.size,
          truncated: false,
          binary: true,
          pdfUrl: grantPdfUrl(path),
        },
      }
    }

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

/** Must run before `app.whenReady()` so Chromium treats the preview scheme as streamable and standard. */
export const registerPreviewScheme = () => {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: previewScheme,
      privileges: {
        standard: true,
        secure: true,
        stream: true,
        supportFetchAPI: true,
      },
    },
  ])
}

export const registerFilePreview = () => {
  protocol.handle(previewScheme, servePdf)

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

  ipcMain.handle(ipcChannels.files.fetchImage, async (_event, url: unknown) => {
    if (typeof url !== 'string') {
      return null
    }

    return (await fetchOutputImage(url).catch(() => undefined)) ?? null
  })
}
