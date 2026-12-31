import type { ChatDraftImage } from './chat.js'
import { existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import { dataDir } from '../storage/json-file.js'
import { chatImageExtensionOf, chatSessionIdPattern } from './chat.js'

/**
 * Kept as files rather than in the draft row: that row is rewritten by every keystroke and a screenshot
 * is megabytes wide. One directory per draft with an index, so a file the index does not list is deleted
 * on the next write.
 */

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
    ref.mimeType in chatImageExtensionOf &&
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

/** Fast check for whether a draft has any saved images without reading image bytes. */
export const hasDraftImages = async (draftId: string): Promise<boolean> => {
  if (!usableId(draftId)) {
    return false
  }

  try {
    return (await stat(indexPath(draftId))).size > 2
  } catch {
    return false
  }
}

/**
 * In the order the box shows them. Asynchronous because these are files: a synchronous read in the main
 * process blocks every other reply the window waits for.
 */
export const readDraftImages = async (draftId: string): Promise<ChatDraftImage[]> => {
  if (!usableId(draftId)) {
    return []
  }

  const refs = await readIndex(draftId)
  const images = await Promise.all(
    refs.map(async (ref) => {
      const data = await readBase64(
        path.join(dirOf(draftId), `${ref.id}.${chatImageExtensionOf[ref.mimeType]}`),
      )

      if (!data) {
        return []
      }

      return [{ id: ref.id, mimeType: ref.mimeType, data, ...(ref.name ? { name: ref.name } : {}) }]
    }),
  )

  return images.flat()
}

/** Files already on disk are left alone; an empty box removes the directory. */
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
    const file = `${image.id}.${chatImageExtensionOf[image.mimeType]}`

    refs.push({
      id: image.id,
      mimeType: image.mimeType,
      ...(image.name ? { name: image.name } : {}),
    })

    if (!existsSync(path.join(dir, file))) {
      writeFileSync(path.join(dir, file), Buffer.from(image.data, 'base64'))
    }
  }

  const keep = new Set(refs.map((ref) => `${ref.id}.${chatImageExtensionOf[ref.mimeType]}`))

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

/** Editing text updates the draft row without touching the image directory. */
export const pruneDraftImages = (cutoff: number, active: ReadonlySet<string>) => {
  const root = path.join(dataDir(), 'drafts')
  let entries: string[] = []

  try {
    entries = readdirSync(root)
  } catch {
    return
  }

  for (const entry of entries) {
    try {
      if (!active.has(entry) && statSync(path.join(root, entry)).mtimeMs < cutoff) {
        rmSync(path.join(root, entry), { recursive: true, force: true })
      }
    } catch {
      // Removed between the listing and the check: nothing left to do
    }
  }
}
