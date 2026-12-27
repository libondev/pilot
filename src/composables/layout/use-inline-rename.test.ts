import { describe, expect, it, vi } from 'vite-plus/test'
import { useInlineRename } from './use-inline-rename.js'

describe('useInlineRename', () => {
  it('commits only once when commitRename is triggered twice', () => {
    const commit = vi.fn()
    const { beginRename, renameText, commitRename, renaming } = useInlineRename({
      nameOf: (id) => (id === 'session-1' ? 'Old title' : ''),
      commit,
    })

    beginRename('session-1')
    renameText.value = '  New title  '

    commitRename()
    commitRename()

    expect(renaming.value).toBe('')
    expect(commit).toHaveBeenCalledTimes(1)
    expect(commit).toHaveBeenCalledWith('session-1', 'New title')
  })

  it('does not commit after cancelRename even if blur fires commitRename', () => {
    const commit = vi.fn()
    const { beginRename, renameText, cancelRename, commitRename, renaming } = useInlineRename({
      nameOf: (id) => (id === 'session-1' ? 'Old title' : ''),
      commit,
    })

    beginRename('session-1')
    renameText.value = 'New title'

    cancelRename()
    commitRename()

    expect(renaming.value).toBe('')
    expect(commit).not.toHaveBeenCalled()
  })

  it('ignores blank or unchanged names', () => {
    const commit = vi.fn()
    const { beginRename, renameText, commitRename } = useInlineRename({
      nameOf: () => 'Original',
      commit,
    })

    beginRename('session-1')
    renameText.value = '   '
    commitRename()

    beginRename('session-1')
    renameText.value = 'Original'
    commitRename()

    expect(commit).not.toHaveBeenCalled()
  })
})
