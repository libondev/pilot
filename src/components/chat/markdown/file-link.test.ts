import type { WorkspaceRoot } from '../../../../shared/chat/chat.js'
import { describe, expect, it } from 'vite-plus/test'
import { filePathOfUrl, fileTargetOf, fileUrlOf } from './file-link.js'

const linkFilePath = (href: string, targetRoots: readonly WorkspaceRoot[]) =>
  fileTargetOf(href, targetRoots)?.path ?? ''

const localRoot = (id: string, path: string, name: string | null): WorkspaceRoot => ({
  id,
  connectionId: 'local',
  path,
  name,
})

const roots: WorkspaceRoot[] = [
  localRoot('pilot', 'E:\\work\\pilot', 'pilot'),
  localRoot('docs', 'E:\\work\\docs', 'docs'),
]

describe('linkFilePath', () => {
  it('anchors a relative path to the first root, which is the working directory', () => {
    expect(linkFilePath('tool-test/retest-report.md', roots)).toBe(
      'E:/work/pilot/tool-test/retest-report.md',
    )
  })

  it('uses the root a path is labelled with', () => {
    expect(linkFilePath('docs/readme.md', roots)).toBe('E:/work/docs/readme.md')
  })

  it('numbers roots that share a label', () => {
    const duplicate: WorkspaceRoot[] = [
      localRoot('one', 'E:\\one\\src', null),
      localRoot('two', 'E:\\two\\src', null),
    ]

    expect(linkFilePath('src/a.ts', duplicate)).toBe('E:/one/src/a.ts')
    expect(linkFilePath('src-2/a.ts', duplicate)).toBe('E:/two/src/a.ts')
  })

  it('keeps an absolute path as it is', () => {
    expect(linkFilePath('D:\\Users\\me\\report.md', roots)).toBe('D:/Users/me/report.md')
  })

  it('keeps a network path as it is', () => {
    expect(linkFilePath('\\\\server\\share\\report.md', roots)).toBe('//server/share/report.md')
  })

  it('keeps a drive path an answer wrote with a leading slash', () => {
    expect(linkFilePath('/E:/work/pilot/electron/main.ts', roots)).toBe(
      'E:/work/pilot/electron/main.ts',
    )
  })

  it('drops the location a citation adds', () => {
    expect(linkFilePath('tool-test/retest-report.md:12:3', roots)).toBe(
      'E:/work/pilot/tool-test/retest-report.md',
    )
    expect(linkFilePath('/E:/work/pilot/electron/main.ts:545', roots)).toBe(
      'E:/work/pilot/electron/main.ts',
    )
  })

  it('decodes the percent-encoding a markdown parser adds', () => {
    expect(linkFilePath('src/My%20Files/a%5Cb.ts:12', roots)).toBe(
      'E:/work/pilot/src/My Files/a/b.ts',
    )
  })

  it('keeps a posix absolute path only under posix roots', () => {
    const posix: WorkspaceRoot[] = [localRoot('posix', '/home/me/project', null)]

    expect(linkFilePath('/home/me/other/report.md', posix)).toBe('/home/me/other/report.md')
    expect(linkFilePath('/home/me/other/report.md', roots)).toBe(
      'E:/work/pilot/home/me/other/report.md',
    )
  })

  it('leaves urls and anchors alone', () => {
    expect(linkFilePath('https://example.com/a', roots)).toBe('')
    expect(linkFilePath('#section', roots)).toBe('')
  })
})

describe('filePathOfUrl', () => {
  it('reads a file url as a path', () => {
    expect(filePathOfUrl('file:///C:/Users/me/report.md')).toBe('C:/Users/me/report.md')
    expect(filePathOfUrl('file:///home/me/report.md')).toBe('/home/me/report.md')
    expect(filePathOfUrl('file://server/share/report.md')).toBe('\\\\server\\share\\report.md')
  })

  it('ignores another scheme', () => {
    expect(filePathOfUrl('https://example.com/a')).toBe('')
    expect(filePathOfUrl('tool-test/retest-report.md')).toBe('')
  })
})

describe('fileUrlOf', () => {
  it('builds a file url for a drive path', () => {
    expect(fileUrlOf('D:/Users/me/My Files/a.md')).toBe('file:///D:/Users/me/My%20Files/a.md')
  })

  it('builds a file url for a unix path', () => {
    expect(fileUrlOf('/home/me/a.md')).toBe('file:///home/me/a.md')
  })

  it('builds a file url for a network path', () => {
    expect(fileUrlOf('\\\\server\\share\\a.md')).toBe('file://server/share/a.md')
    expect(fileUrlOf('//server/share/a.md')).toBe('file://server/share/a.md')
  })

  it('has no href for a relative path', () => {
    expect(fileUrlOf('tool-test/retest-report.md')).toBe('')
  })
})

describe('fileTargetOf', () => {
  it('reads GitHub-style hash line anchors from file URLs and relative paths', () => {
    expect(fileTargetOf('file:///e:/Codes/pilot/src/a.ts#L16-L18', roots)).toEqual({
      path: 'e:/Codes/pilot/src/a.ts',
      line: 16,
    })
    expect(fileTargetOf('src/a.ts#L16-L18', roots)).toEqual({
      path: 'E:/work/pilot/src/a.ts',
      line: 16,
    })
    expect(fileTargetOf('src/a.ts#L16C4', roots)).toEqual({
      path: 'E:/work/pilot/src/a.ts',
      line: 16,
      column: 4,
    })
  })
})
