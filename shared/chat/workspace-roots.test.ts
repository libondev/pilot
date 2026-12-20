import { describe, expect, it } from 'vite-plus/test'
import { namedRootsOfPaths, rootNamedBy } from './workspace-labels.js'

describe('namedRootsOfPaths', () => {
  it('labels roots by folder name and keeps repeated names apart', () => {
    expect(namedRootsOfPaths(['E:\\one\\src', 'E:\\two\\src', 'E:\\two\\docs'])).toEqual([
      { label: 'src', path: 'E:\\one\\src', connectionId: 'local' },
      { label: 'src-2', path: 'E:\\two\\src', connectionId: 'local' },
      { label: 'docs', path: 'E:\\two\\docs', connectionId: 'local' },
    ])
  })
})

describe('rootNamedBy', () => {
  const roots = namedRootsOfPaths(['E:\\one\\src', 'E:\\two\\docs'])

  it('splits a path its first segment labels', () => {
    expect(rootNamedBy(roots, 'docs/readme.md')).toEqual({
      root: { label: 'docs', path: 'E:\\two\\docs', connectionId: 'local' },
      rest: ['readme.md'],
    })
  })

  it('has no match for an unlabelled path', () => {
    expect(rootNamedBy(roots, 'readme.md')).toBeNull()
  })
})
