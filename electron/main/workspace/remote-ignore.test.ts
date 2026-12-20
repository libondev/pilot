import { describe, expect, it } from 'vite-plus/test'
import { isIgnoredByRules, parseRemoteIgnoreRule } from './remote-ignore.js'

describe('remote ignore rule chain', () => {
  it('parses files with BOM/comments and skips empty files', () => {
    expect(parseRemoteIgnoreRule('# comment\n\n', '/repo')).toBeNull()
    expect(parseRemoteIgnoreRule('\ufeff# comment\r\n*.tmp\r\n', '/repo')).not.toBeNull()
  })

  it('applies ancestor rules weakest first and honors nested negations', () => {
    const parent = parseRemoteIgnoreRule('dist/\n*.log\n', '/repo')!
    const child = parseRemoteIgnoreRule('!keep.log\n', '/repo/sub')!
    const grandchild = parseRemoteIgnoreRule('keep.log\n', '/repo/sub/deep')!

    expect(isIgnoredByRules([parent], '/repo/dist', true)).toBe(true)
    expect(isIgnoredByRules([parent], '/repo/sub/app.log', false)).toBe(true)
    expect(isIgnoredByRules([parent, child], '/repo/sub/keep.log', false)).toBe(false)
    expect(isIgnoredByRules([parent, child], '/repo/keep.log', false)).toBe(true)
    expect(isIgnoredByRules([parent, child, grandchild], '/repo/sub/deep/keep.log', false)).toBe(
      true,
    )
  })

  it('ignores rules whose base is not an ancestor of the path', () => {
    const child = parseRemoteIgnoreRule('*.log\n', '/repo/sub')!

    expect(isIgnoredByRules([child], '/repo/app.log', false)).toBe(false)
    expect(isIgnoredByRules([child], '/repo/sub/app.log', false)).toBe(true)
  })
})
