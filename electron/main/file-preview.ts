import type { ChatImage } from '../../shared/chat/chat.js'
import type { FilePreviewResult } from '../../shared/files/file-preview.js'
import type { ConnectionId, WorkspaceLocation } from '../../shared/workspace/connections.js'
import { ipcMain, net, protocol, shell } from 'electron'
import { randomUUID } from 'node:crypto'
import { basename, posix } from 'node:path'
import { pathToFileURL } from 'node:url'
import { maxChatImageBytes } from '../../shared/chat/chat.js'
import { fileNameOf } from '../../shared/core/file-name.js'
import { detectImageMimeType } from '../../shared/core/image-bytes.js'
import { isDrivePath, isUncPath } from '../../shared/core/path-text.js'
import { ipcChannels } from '../../shared/ipc/channels.js'
import { isLocalConnectionId, localConnectionId } from '../../shared/workspace/connections.js'
import { fetchOutputImage } from './chat-output-images.js'
import { pickPaths } from './dialogs.js'
import { locationOfPathInContainers } from './workspace/locations.js'
import { RemoteError } from './workspace/protocol.js'
import { workspaceBackend } from './workspace/registry.js'
import { revealPathOfLocation } from './workspace/reveal.js'

// A preview is read by a person, not indexed: past this the panel says so and shows the head
const MAX_BYTES = 512 * 1024

// Only files the preview IPC explicitly authorized can be streamed through this scheme, so an
// untrusted frame or XSS payload cannot read arbitrary paths from disk.
export const previewScheme = 'pilot-preview'
const previewHost = 'pdf'
const maxTokens = 64

const MISSING: FilePreviewResult = { ok: false, reason: 'missing' }

type PreviewTarget = {
  location: WorkspaceLocation
  name: string
  size: number | null
}

const authorizedPdfs = new Map<string, PreviewTarget>()

const isPdfBytes = (head: Buffer) =>
  head.length >= 5 &&
  head[0] === 0x25 &&
  head[1] === 0x50 &&
  head[2] === 0x44 &&
  head[3] === 0x46 &&
  head[4] === 0x2d

const grantPdfUrl = (location: WorkspaceLocation, path: string, size: number | null) => {
  const token = randomUUID()

  authorizedPdfs.set(token, { location, name: fileNameOf(path), size })

  if (authorizedPdfs.size > maxTokens) {
    const oldest = authorizedPdfs.keys().next().value

    if (oldest !== undefined) {
      authorizedPdfs.delete(oldest)
    }
  }

  return `${previewScheme}://${previewHost}/${token}/${encodeURIComponent(fileNameOf(path))}`
}

const remotePdfStream = (
  location: WorkspaceLocation,
  contentLength: number | null,
): ReadableStream<Uint8Array> => {
  let offset = 0
  const chunkSize = 256 * 1024

  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        if (contentLength !== null && offset >= contentLength) {
          controller.close()
          return
        }

        const chunk = await workspaceBackend(location.connectionId).fs.readRange(
          location,
          offset,
          chunkSize,
        )

        if (chunk.length === 0) {
          controller.close()
          return
        }

        offset += chunk.length
        controller.enqueue(new Uint8Array(chunk))
      } catch (error) {
        controller.error(error)
      }
    },
  })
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

  const target = authorizedPdfs.get(token)

  if (!target) {
    return new Response(null, { status: 404 })
  }

  try {
    if (isLocalConnectionId(target.location.connectionId)) {
      const response = await net.fetch(pathToFileURL(target.location.path).href, {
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
    }

    const headers = new Headers({
      'content-type': 'application/pdf',
      'content-disposition': 'inline',
      'accept-ranges': 'none',
    })

    if (target.size !== null) {
      headers.set('content-length', String(target.size))
    }

    return new Response(
      request.method === 'HEAD' ? null : remotePdfStream(target.location, target.size),
      {
        status: 200,
        headers,
      },
    )
  } catch {
    return new Response(null, { status: 404 })
  }
}

const isHostWindowsPath = (value: string) =>
  isDrivePath(value) || isUncPath(value) || /^\/\/[^\\/\s]+\//.test(value)

/** Uses an explicit remote connection for outside-root POSIX paths (e.g. /tmp), keeping host paths local. */
export const previewLocationOf = (path: string, connectionId?: ConnectionId): WorkspaceLocation => {
  if (connectionId && !isLocalConnectionId(connectionId)) {
    if (isHostWindowsPath(path)) {
      return { connectionId: localConnectionId, path }
    }

    return { connectionId, path: posix.normalize(path) }
  }

  if (connectionId === localConnectionId) {
    return { connectionId: localConnectionId, path }
  }

  return locationOfPathInContainers(path)
}

const previewOf = async (path: string, connectionId?: ConnectionId): Promise<FilePreviewResult> => {
  const location = previewLocationOf(path, connectionId)

  try {
    const backend = workspaceBackend(location.connectionId)
    const info = await backend.fs.stat(location)

    if (info.type === 'dir') {
      return { ok: false, reason: 'directory' }
    }

    const head =
      info.size <= MAX_BYTES
        ? await backend.fs.readFile(location, { maxBytes: MAX_BYTES })
        : await backend.fs.readRange(location, 0, MAX_BYTES)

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
          pdfUrl: grantPdfUrl(location, path, info.size),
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
    const code = cause instanceof RemoteError ? cause.code : (cause as NodeJS.ErrnoException).code

    return {
      ok: false,
      reason: code === 'not_found' || code === 'ENOENT' ? 'missing' : 'unreadable',
    }
  }
}

export const readFileImage = async (
  path: string,
  connectionId?: ConnectionId,
): Promise<ChatImage | null> => {
  const location = previewLocationOf(path, connectionId)

  try {
    const backend = workspaceBackend(location.connectionId)
    const info = await backend.fs.stat(location)

    if (info.type === 'dir' || info.size > maxChatImageBytes) {
      return null
    }

    const bytes = await backend.fs.readFile(location, { maxBytes: maxChatImageBytes })
    const mimeType = detectImageMimeType(bytes)

    return mimeType ? { mimeType, data: bytes.toString('base64'), name: fileNameOf(path) } : null
  } catch {
    return null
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

  ipcMain.handle(ipcChannels.files.read, (_event, path: unknown, connectionId: unknown) =>
    typeof path === 'string' && path
      ? previewOf(path, typeof connectionId === 'string' && connectionId ? connectionId : undefined)
      : MISSING,
  )

  ipcMain.handle(ipcChannels.files.reveal, (_event, path: unknown, connectionId: unknown) => {
    if (typeof path === 'string' && path) {
      const location = previewLocationOf(
        path,
        typeof connectionId === 'string' && connectionId ? connectionId : undefined,
      )
      const target = revealPathOfLocation(location)

      if (target) {
        shell.showItemInFolder(target)
      }
    }
  })

  ipcMain.handle(ipcChannels.files.pick, async () => {
    const [path] = await pickPaths({ properties: ['openFile'] })

    return path ?? ''
  })

  ipcMain.handle(ipcChannels.files.pickMany, () =>
    pickPaths({ properties: ['openFile', 'multiSelections'] }),
  )

  ipcMain.handle(ipcChannels.files.image, (_event, path: unknown, connectionId: unknown) =>
    typeof path === 'string' && path
      ? readFileImage(
          path,
          typeof connectionId === 'string' && connectionId ? connectionId : undefined,
        )
      : null,
  )

  ipcMain.handle(ipcChannels.files.fetchImage, async (_event, url: unknown) => {
    if (typeof url !== 'string') {
      return null
    }

    return (await fetchOutputImage(url).catch(() => undefined)) ?? null
  })
}
