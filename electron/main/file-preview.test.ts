import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vite-plus/test'
import { maxChatImageBytes } from '../../shared/chat/chat.js'
import { previewLocationOf, readFileImage } from './file-preview.js'

describe('previewLocationOf', () => {
  it('routes an explicit remote connectionId to outside-root POSIX paths', () => {
    expect(previewLocationOf('/tmp/review.html', 'wsl-ubuntu')).toEqual({
      connectionId: 'wsl-ubuntu',
      path: '/tmp/review.html',
    })
    expect(previewLocationOf('/tmp/../var/tmp/review.html', 'wsl-ubuntu')).toEqual({
      connectionId: 'wsl-ubuntu',
      path: '/var/tmp/review.html',
    })
  })

  it('keeps Windows drive and UNC paths local even with an explicit remote connectionId', () => {
    expect(previewLocationOf('C:/Users/a.html', 'wsl-ubuntu')).toEqual({
      connectionId: 'local',
      path: 'C:/Users/a.html',
    })
    expect(previewLocationOf('\\\\server\\share\\a.html', 'wsl-ubuntu')).toEqual({
      connectionId: 'local',
      path: '\\\\server\\share\\a.html',
    })
    expect(previewLocationOf('//server/share/a.html', 'wsl-ubuntu')).toEqual({
      connectionId: 'local',
      path: '//server/share/a.html',
    })
  })

  it('keeps an explicit local connectionId on the local connection', () => {
    expect(previewLocationOf('/tmp/review.html', 'local')).toEqual({
      connectionId: 'local',
      path: '/tmp/review.html',
    })
  })
})

describe('readFileImage', () => {
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64',
  )

  const withDir = async (run: (dir: string) => Promise<void>) => {
    const dir = mkdtempSync(join(tmpdir(), 'pilot-file-image-'))

    try {
      await run(dir)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }

  it('returns the detected image bytes when the file is a PNG', () =>
    withDir(async (dir) => {
      const path = join(dir, 'feishu-login-qr.png')
      writeFileSync(path, png)

      await expect(readFileImage(path, 'local')).resolves.toEqual({
        mimeType: 'image/png',
        data: png.toString('base64'),
        name: 'feishu-login-qr.png',
      })
    }))

  it('returns null for a non-image file, a missing path or a directory', () =>
    withDir(async (dir) => {
      const text = join(dir, 'note.txt')
      writeFileSync(text, 'not an image')

      await expect(readFileImage(text, 'local')).resolves.toBeNull()
      await expect(readFileImage(join(dir, 'missing.png'), 'local')).resolves.toBeNull()
      await expect(readFileImage(dir, 'local')).resolves.toBeNull()
    }))

  it('returns null for an image past the chat image byte cap', () =>
    withDir(async (dir) => {
      const path = join(dir, 'huge.png')
      const bytes = Buffer.alloc(maxChatImageBytes + 1)

      png.copy(bytes)
      writeFileSync(path, bytes)

      await expect(readFileImage(path, 'local')).resolves.toBeNull()
    }))
})
