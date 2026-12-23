import type { WorkspaceRoot } from '../../../../shared/chat/chat.js'
import { describe, expect, it } from 'vite-plus/test'
import { linkTargetOf } from './link-target.js'

const roots: WorkspaceRoot[] = [
  { id: 'pilot', connectionId: 'local', path: 'E:\\work\\pilot', name: 'pilot' },
]

describe('linkTargetOf', () => {
  it('opens a relative path under the workspace root', () => {
    expect(linkTargetOf('tool-test/retest-report.md', roots)).toEqual({
      kind: 'file',
      path: 'E:/work/pilot/tool-test/retest-report.md',
      href: 'file:///E:/work/pilot/tool-test/retest-report.md',
    })
  })

  it('opens an absolute path without a root', () => {
    expect(linkTargetOf('D:\\Users\\me\\report.md', [])).toEqual({
      kind: 'file',
      path: 'D:/Users/me/report.md',
      href: 'file:///D:/Users/me/report.md',
    })
  })

  it('opens a network path', () => {
    expect(linkTargetOf('\\\\server\\share\\report.md', [])).toEqual({
      kind: 'file',
      path: '//server/share/report.md',
      href: 'file://server/share/report.md',
    })
  })

  it('opens a file url on its own, without a root', () => {
    expect(linkTargetOf('file:///C:/Users/me/report.md', [])).toEqual({
      kind: 'file',
      path: 'C:/Users/me/report.md',
      href: 'file:///C:/Users/me/report.md',
    })
  })

  it('opens a cited file once, without doubling the workspace root', () => {
    expect(linkTargetOf('/E:/work/pilot/electron/main.ts:545', roots)).toEqual({
      kind: 'file',
      path: 'E:/work/pilot/electron/main.ts',
      line: 545,
      href: 'file:///E:/work/pilot/electron/main.ts',
    })
  })

  it('keeps the line and column of a file link', () => {
    expect(linkTargetOf('src/app.ts:12:3', roots)).toEqual({
      kind: 'file',
      path: 'E:/work/pilot/src/app.ts',
      line: 12,
      column: 3,
      href: 'file:///E:/work/pilot/src/app.ts',
    })
  })

  it('decodes the percent-encoded href a markdown parser produces', () => {
    expect(linkTargetOf('E:/work/My%20Files/a%5Cb.ts:7', [])).toEqual({
      kind: 'file',
      path: 'E:/work/My Files/a/b.ts',
      line: 7,
      href: 'file:///E:/work/My%20Files/a/b.ts',
    })
  })

  it('keeps a port on a web address', () => {
    expect(linkTargetOf('https://example.com:8080/a', roots)).toEqual({
      kind: 'url',
      url: 'https://example.com:8080/a',
      href: 'https://example.com:8080/a',
    })
  })

  it('opens a web address in the browser', () => {
    expect(linkTargetOf('https://example.com/a?b=c', roots)).toEqual({
      kind: 'url',
      url: 'https://example.com/a?b=c',
      href: 'https://example.com/a?b=c',
    })
  })

  it('has no target for an anchor or another scheme', () => {
    expect(linkTargetOf('#section', roots)).toBeNull()
    expect(linkTargetOf('mailto:me@example.com', roots)).toBeNull()
  })

  it('attaches the remote connectionId for relative and outside-root POSIX paths', () => {
    const remoteRoots: WorkspaceRoot[] = [
      { id: 'app', connectionId: 'wsl-ubuntu', path: '/home/dev/app', name: 'app' },
    ]

    expect(linkTargetOf('src/main.ts:10', remoteRoots)).toEqual({
      kind: 'file',
      path: '/home/dev/app/src/main.ts',
      connectionId: 'wsl-ubuntu',
      line: 10,
      href: 'file:///home/dev/app/src/main.ts',
    })
    expect(linkTargetOf('/tmp/review-auth-20261222-1130.html', remoteRoots)).toEqual({
      kind: 'file',
      path: '/tmp/review-auth-20261222-1130.html',
      connectionId: 'wsl-ubuntu',
      href: 'file:///tmp/review-auth-20261222-1130.html',
    })
  })

  it('keeps host Windows drive paths local under a remote workspace', () => {
    const remoteRoots: WorkspaceRoot[] = [
      { id: 'app', connectionId: 'wsl-ubuntu', path: '/home/dev/app', name: 'app' },
    ]

    expect(linkTargetOf('C:/Users/me/.agents/skills/foo/SKILL.md', remoteRoots)).toEqual({
      kind: 'file',
      path: 'C:/Users/me/.agents/skills/foo/SKILL.md',
      href: 'file:///C:/Users/me/.agents/skills/foo/SKILL.md',
    })
  })

  it('omits connectionId for local POSIX roots', () => {
    const localPosixRoots: WorkspaceRoot[] = [
      { id: 'app', connectionId: 'local', path: '/home/dev/app', name: 'app' },
    ]

    expect(linkTargetOf('/tmp/review-local.html', localPosixRoots)).toEqual({
      kind: 'file',
      path: '/tmp/review-local.html',
      href: 'file:///tmp/review-local.html',
    })
  })

  it('keeps a relative path openable even before roots are known', () => {
    expect(linkTargetOf('tool-test/retest-report.md', [])).toEqual({
      kind: 'file',
      path: 'tool-test/retest-report.md',
    })
  })
})
