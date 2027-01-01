import { describe, expect, it, vi } from 'vite-plus/test'
import { changedSettingKeys } from './settings.js'

vi.mock('electron', () => ({
  app: { getPath: () => '' },
  BrowserWindow: { getAllWindows: () => [] },
  dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }) },
  ipcMain: { handle: () => {} },
  shell: { openPath: async () => '' },
}))

vi.mock('./hooks/emit.js', () => ({ emitConfigChange: () => {} }))

describe('changedSettingKeys', () => {
  it('reports added, removed and modified keys only', () => {
    expect(
      changedSettingKeys(
        { 'skills.files': ['a'], 'settings.section': 'general', 'prompt.custom': 'x' },
        { 'skills.files': ['a', 'b'], 'settings.section': 'general', 'chat.agent': 'build' },
      ),
    ).toEqual(['skills.files', 'prompt.custom', 'chat.agent'])
  })

  it('compares nested values by content rather than identity', () => {
    expect(changedSettingKeys({ 'chat.efforts': { a: 1 } }, { 'chat.efforts': { a: 1 } })).toEqual(
      [],
    )
    expect(
      changedSettingKeys(
        { 'chat.compaction': { keep: true } },
        { 'chat.compaction': { keep: false } },
      ),
    ).toEqual(['chat.compaction'])
  })
})
