import type { ChatDraftImage } from './chat.js'
import {
  existsSync,
  mkdirSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { dataDir } from '../storage/json-file.js'
import { chatSessionIdPattern } from './chat.js'

/**
 * The pictures of an unsent prompt, kept as files rather than as part of the draft row: that row is
 * rewritten by every keystroke of the box, and a screenshot is megabytes wide. One directory per
 * draft, with an index that names its pictures, so a draft and its pictures cannot go out of step —
 * a file the index does not list is deleted on the next write.
 */

const extensionOf: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
}

/** Ids become file names here, so anything else never reaches the file system. */
const usableId = (id: string) => chatSessionIdPattern.test(id)

const dirOf = (draftId: string) => path.join(dataDir(), 'drafts', draftId)
const indexPath = (draftId: string) => path.join(dirOf(draftId), 'index.json')

type DraftImageRef = {
  id: string
  mimeType: string
  name?: string
}

const isRef = (value: unknown): value is DraftImageRef => {
  if (typeof value !== 'object' || value === null) {
    return false
  }

  const ref = value as Record<string, unknown>

  return (
    typeof ref.id === 'string' &&
    typeof ref.mimeType === 'string' &&
    ref.mimeType in extensionOf &&
    (ref.name === undefined || typeof ref.name === 'string')
  )
}

/** A hand-edited or truncated index reads as "no pictures", which the box can still be typed into. */
const readIndex = async (draftId: string): Promise<DraftImageRef[]> => {
  try {
    const parsed: unknown = JSON.parse(await readFile(indexPath(draftId), 'utf8'))

    return Array.isArray(parsed) ? parsed.filter(isRef) : []
  } catch {
    return []
  }
}

const readBase64 = async (file: string): Promise<string | undefined> => {
  try {
    return (await readFile(file)).toString('base64')
  } catch {
    return undefined
  }
}

/**
 * The pictures an unsent prompt holds, in the order the box shows them. Asynchronous because these
 * are files: the IPC handler used to read them synchronously in the main process, where the disk
 * delay blocked every other reply the window was waiting for.
 */
export const readDraftImages = async (draftId: string): Promise<ChatDraftImage[]> => {
  if (!usableId(draftId)) {
    return []
  }

  const refs = await readIndex(draftId)
  const images = await Promise.all(
    refs.map(async (ref) => {
      const data = await readBase64(path.join(dirOf(draftId), `${ref.id}.${extensionOf[ref.mimeType]}`))

      return data
        ? [{ id: ref.id, mimeType: ref.mimeType, data, ...(ref.name ? { name: ref.name } : {}) }]
        : []
    }),
  )

  return images.flat()
}

/**
 * Stores them as they stand: files already on disk are left alone, dropped pictures are deleted, and
 * an empty box removes the directory instead of leaving an empty one behind.
 */
export const writeDraftImages = (draftId: string, images: readonly ChatDraftImage[]) => {
  if (!usableId(draftId)) {
    return
  }

  const dir = dirOf(draftId)

  if (!images.length) {
    rmSync(dir, { recursive: true, force: true })

    return
  }

  mkdirSync(dir, { recursive: true })

  const refs: DraftImageRef[] = []

  for (const image of images) {
    const file = `${image.id}.${extensionOf[image.mimeType]}`

    refs.push({
      id: image.id,
      mimeType: image.mimeType,
      ...(image.name ? { name: image.name } : {}),
    })

    if (!existsSync(path.join(dir, file))) {
      writeFileSync(path.join(dir, file), Buffer.from(image.data, 'base64'))
    }
  }

  const keep = new Set(refs.map((ref) => `${ref.id}.${extensionOf[ref.mimeType]}`))

  for (const entry of readdirSync(dir)) {
    if (entry !== 'index.json' && !keep.has(entry)) {
      rmSync(path.join(dir, entry), { force: true })
    }
  }

  writeFileSync(indexPath(draftId), JSON.stringify(refs))
}

export const forgetDraftImages = (draftId: string) => {
  if (!usableId(draftId)) {
    return
  }

  rmSync(dirOf(draftId), { recursive: true, force: true })
}

/** A directory nothing has touched in `maxAgeMs` belongs to a draft that will never be sent. */
export const pruneDraftImages = (maxAgeMs: number) => {
  const root = path.join(dataDir(), 'drafts')
  const cutoff = Date.now() - maxAgeMs
  let entries: string[] = []

  try {
    entries = readdirSync(root)
  } catch {
    return
  }

  for (const entry of entries) {
    try {
      if (statSync(path.join(root, entry)).mtimeMs < cutoff) {
        rmSync(path.join(root, entry), { recursive: true, force: true })
      }
    } catch {
      // Removed between the listing and the check: nothing left to do
    }
  }
}
