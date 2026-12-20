import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vite-plus/test'
import { readReferenceImages } from './image-draw.js'
import { createPathResolver } from './tools/paths.js'

const tempDirs: string[] = []

const createTempWorkspace = () => {
  const dir = mkdtempSync(join(tmpdir(), 'pilot-ref-images-'))
  tempDirs.push(dir)

  return dir
}

const pngHeader = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00])
const jpegHeader = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10])

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()

    if (dir) {
      rmSync(dir, { recursive: true, force: true })
    }
  }
})

describe('readReferenceImages', () => {
  it('reads workspace-relative PNG and JPEG files with detected MIME types', async () => {
    const dir = createTempWorkspace()
    writeFileSync(join(dir, 'a.png'), pngHeader)
    writeFileSync(join(dir, 'b.jpg'), jpegHeader)

    const resolvePath = createPathResolver([{ label: 'ws', path: dir, connectionId: 'local' }])
    const images = await readReferenceImages(['a.png', 'b.jpg'], resolvePath)

    expect(images).toEqual([
      { data: pngHeader.toString('base64'), mimeType: 'image/png' },
      { data: jpegHeader.toString('base64'), mimeType: 'image/jpeg' },
    ])
  })

  it('rejects non-image files and missing paths with a clear message', async () => {
    const dir = createTempWorkspace()
    writeFileSync(join(dir, 'notes.txt'), 'not an image')

    const resolvePath = createPathResolver([{ label: 'ws', path: dir, connectionId: 'local' }])

    await expect(readReferenceImages(['notes.txt'], resolvePath)).rejects.toThrow(
      /not a supported PNG, JPEG, WebP or GIF image/,
    )
    await expect(readReferenceImages(['missing.png'], resolvePath)).rejects.toThrow(
      /could not be read/,
    )
    await expect(readReferenceImages(['.'], resolvePath)).rejects.toThrow(/is not a file/)
  })
})
