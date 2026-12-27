import type { CodespaceConnection } from '../../shared/workspace/connections.js'
import { describe, expect, it } from 'vite-plus/test'
import { pickActiveCodespaces } from './quit-codespaces.js'

const codespace = (id: string): CodespaceConnection => ({
  id,
  kind: 'codespace',
  name: id,
  codespace: `github/${id}`,
})

describe('pickActiveCodespaces', () => {
  it('keeps only connected codespaces that still carry running work', () => {
    const live = [codespace('alpha'), codespace('beta')]

    expect(pickActiveCodespaces(live, new Set(['beta'])).map((entry) => entry.id)).toEqual(['beta'])
    expect(pickActiveCodespaces(live, new Set())).toEqual([])
  })
})
