import { describe, expect, it } from 'vite-plus/test'
import {
  buildCodespacePortForwardArgs,
  buildCodespaceSshArgs,
  buildCodespaceStartArgs,
  buildCodespaceStopArgs,
  classifyCodespaceFailure,
  isCodespaceStoppedState,
  parseCodespaceList,
} from './codespace.js'

describe('codespace args', () => {
  it('passes one remote command after --', () => {
    expect(buildCodespaceSshArgs('repo-abc', "sh -c 'uname -m'")).toEqual([
      'codespace',
      'ssh',
      '-c',
      'repo-abc',
      '--',
      "sh -c 'uname -m'",
    ])
  })

  it('passes ssh tunnel flags after -- for port forwarding', () => {
    expect(buildCodespacePortForwardArgs('repo-abc', 41000, 3000)).toEqual([
      'codespace',
      'ssh',
      '-c',
      'repo-abc',
      '--',
      '-N',
      '-L',
      '127.0.0.1:41000:127.0.0.1:3000',
    ])
  })

  it('starts via the authenticated codespaces API', () => {
    expect(buildCodespaceStartArgs('repo-abc')).toEqual([
      'api',
      '--method',
      'POST',
      '/user/codespaces/repo-abc/start',
    ])
  })

  it('stops via the authenticated codespaces API', () => {
    expect(buildCodespaceStopArgs('repo-abc')).toEqual([
      'api',
      '--method',
      'POST',
      '/user/codespaces/repo-abc/stop',
    ])
  })
})

describe('classifyCodespaceFailure', () => {
  it('classifies missing scope, missing codespace, stopped state and network errors', () => {
    expect(
      classifyCodespaceFailure({
        code: 1,
        stderr:
          'This API operation needs the "codespace" scope. To request it, run: gh auth refresh -h github.com -s codespace',
      }).code,
    ).toBe('auth_failed')
    expect(
      classifyCodespaceFailure({
        code: 1,
        stderr: 'getting full codespace details: HTTP 404: Not Found',
      }).code,
    ).toBe('codespace_missing')
    expect(
      classifyCodespaceFailure({ code: 1, stderr: 'Codespace repo-abc is stopped' }).code,
    ).toBe('codespace_stopped')
    expect(
      classifyCodespaceFailure({
        code: 1,
        stderr: 'error connecting to api.github.com: dial tcp: i/o timeout',
      }).code,
    ).toBe('unreachable')
    expect(
      classifyCodespaceFailure({
        error: Object.assign(new Error('spawn gh ENOENT'), { code: 'ENOENT' }),
      }).code,
    ).toBe('not_installed')
  })
})

describe('codespace state', () => {
  it('treats gh Shutdown state as stopped', () => {
    expect(isCodespaceStoppedState('Shutdown')).toBe(true)
    expect(isCodespaceStoppedState('Stopped')).toBe(true)
    expect(isCodespaceStoppedState('Available')).toBe(false)
    expect(isCodespaceStoppedState('Starting')).toBe(false)
  })
})

describe('parseCodespaceList', () => {
  it('normalizes rows and drops entries without a name', () => {
    const rows = parseCodespaceList(
      JSON.stringify([
        {
          name: 'demo-abc',
          displayName: 'demo',
          repository: 'owner/demo',
          state: 'Available',
        },
        { name: 'bare' },
        { displayName: 'missing-name', state: 'Stopped' },
      ]),
    )

    expect(rows).toEqual([
      { name: 'demo-abc', displayName: 'demo', repository: 'owner/demo', state: 'Available' },
      { name: 'bare', displayName: 'bare', repository: '', state: 'Unknown' },
    ])
  })

  it('returns an empty list for malformed output', () => {
    expect(parseCodespaceList('not json')).toEqual([])
    expect(parseCodespaceList('{}')).toEqual([])
  })
})
