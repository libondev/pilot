import type { DispatchContext } from './dispatch.js'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vite-plus/test'
import { setDataDirForTest } from '../../../shared/storage/json-file.js'

const enabled = process.env.PILOT_TEST_WSL === '1'
const distro = process.env.PILOT_TEST_WSL_DISTRO?.trim() || 'Ubuntu'

describe.skipIf(!enabled)('remote workspace hooks integration', () => {
  const connectionId = `wsl-hooks-${randomUUID()}`
  const dataHome = mkdtempSync(join(tmpdir(), 'pilot-hooks-'))
  let root = ''
  let dispatch: typeof import('./dispatch.js').dispatch
  let workspaceBackend: typeof import('../workspace/registry.js').workspaceBackend
  let removeWorkspaceConnection: typeof import('../workspace/registry.js').removeWorkspaceConnection
  let writeSettings: typeof import('../settings-write.js').writeSettings
  let backend: ReturnType<typeof import('../workspace/registry.js').workspaceBackend>
  let closeChatDatabase: () => void

  const context = (override: Partial<DispatchContext> = {}): DispatchContext => ({
    signal: new AbortController().signal,
    sessionId: randomUUID(),
    runId: randomUUID(),
    cwd: root,
    roots: [root],
    rootConnectionId: connectionId,
    ...override,
  })

  beforeAll(async () => {
    setDataDirForTest(dataHome)
    const { saveStoredConnection } = await import('../../../shared/workspace/connection-store.js')
    const db = await import('../../../shared/chat/chat-db.js')
    const registry = await import('../workspace/registry.js')
    const hooksDispatch = await import('./dispatch.js')
    const settingsWrite = await import('../settings-write.js')

    closeChatDatabase = db.closeChatDatabase
    dispatch = hooksDispatch.dispatch
    workspaceBackend = registry.workspaceBackend
    removeWorkspaceConnection = registry.removeWorkspaceConnection
    writeSettings = settingsWrite.writeSettings

    saveStoredConnection({ id: connectionId, kind: 'wsl', name: 'WSL hooks', distro })
    backend = workspaceBackend(connectionId)
    const state = await registry.ensureWorkspaceConnection(connectionId)
    expect(state.state).toBe('ready')
    const home = state.state === 'ready' ? state.home : ''

    root = `${home}/.cache/pilot-hooks-${randomUUID()}`
    await backend.fs.mkdir({ connectionId, path: `${root}/.agents` }, { recursive: true })
    await backend.fs.writeFile(
      { connectionId, path: `${root}/.agents/hooks.json` },
      Buffer.from(
        JSON.stringify({
          version: 1,
          hooks: {
            UserPromptSubmit: [
              {
                matcher: '*',
                hooks: [
                  {
                    type: 'command',
                    command: `printf 'remote-hook:%s:%s' "$PILOT_PROJECT_DIR" "$PWD"`,
                  },
                  {
                    type: 'command',
                    command: 'printf',
                    args: ['args:%s', 'hello world'],
                  },
                ],
              },
            ],
            PreToolUse: [
              {
                matcher: 'bash',
                hooks: [
                  {
                    type: 'command',
                    command: `printf 'blocked-by-hook' >&2; exit 2`,
                  },
                ],
              },
            ],
          },
        }),
      ),
      { createMode: 0o644 },
    )
    await backend.fs.mkdir({ connectionId, path: `${root}/.agents/commands` }, { recursive: true })
    await backend.fs.writeFile(
      { connectionId, path: `${root}/.agents/commands/remote-hook-command.md` },
      Buffer.from(
        '---\nhooks:\n  UserPromptSubmit:\n    - hooks:\n        - type: command\n          command: echo frontmatter-$(uname -s)\n---\n\nCommand body\n',
      ),
      { createMode: 0o644 },
    )
    writeSettings({ 'hooks.enabled': true, 'hooks.trustedWorkspaces': [] })
  }, 120_000)

  afterAll(async () => {
    await backend?.fs
      .remove({ connectionId, path: root }, { recursive: true })
      .catch(() => undefined)
    removeWorkspaceConnection?.(connectionId)
    closeChatDatabase?.()
    setDataDirForTest(undefined)
    rmSync(dataHome, { recursive: true, force: true })
  }, 60_000)

  it('skips untrusted remote hooks, then runs command handlers in the remote cwd once trusted', async () => {
    const prompt = {
      hook_event_name: 'UserPromptSubmit' as const,
      prompt: 'hello',
    }
    const untrusted = await dispatch('UserPromptSubmit', prompt, context())

    expect(untrusted.results).toEqual([])
    expect(untrusted.additionalContext).toEqual([])

    writeSettings({
      'hooks.trustedWorkspaces': [{ connectionId: 'local', path: root }],
    })

    const wrongIdentity = await dispatch('UserPromptSubmit', prompt, context())

    expect(wrongIdentity.results).toEqual([])

    writeSettings({
      'hooks.trustedWorkspaces': [{ connectionId, path: root }],
    })

    const outcome = await dispatch('UserPromptSubmit', prompt, context())
    const text = outcome.additionalContext.join('\n')

    expect(text).toContain(`remote-hook:${root}:${root}`)
    expect(text).toContain('args:hello world')
    expect(outcome.results.every((result) => result.status === 'ok')).toBe(true)

    const { hookState } = await import('./store.js')
    const settingsHooks = (await hookState()).value.hooks

    expect(
      settingsHooks.some(
        (view) =>
          view.source === 'project' && view.connectionId === connectionId && view.cwd === root,
      ),
    ).toBe(true)

    const blocked = await dispatch(
      'PreToolUse',
      {
        hook_event_name: 'PreToolUse',
        tool_name: 'bash',
        tool_name_raw: 'bash',
        tool_input: { command: 'echo hi' },
      },
      context(),
    )

    expect(blocked.results[0]?.status).toBe('blocked')
    expect(blocked.blockReason).toContain('blocked-by-hook')
  }, 90_000)

  it('runs remote workspace frontmatter hooks remotely and keeps user hooks on the host', async () => {
    writeSettings({
      'hooks.trustedWorkspaces': [{ connectionId, path: root }],
    })

    const { registerFrontmatterHooks } = await import('./frontmatter.js')
    const { reloadUserHooks } = await import('./store.js')
    const { hooksFile } = await import('../../../shared/hooks/config.js')
    const sessionId = randomUUID()

    await registerFrontmatterHooks(sessionId, [{ label: 'repo', path: root, connectionId }])

    const frontmatterOutcome = await dispatch(
      'UserPromptSubmit',
      { hook_event_name: 'UserPromptSubmit', prompt: 'hello' },
      context({ sessionId }),
    )

    expect(frontmatterOutcome.additionalContext.join('\n')).toContain('frontmatter-Linux')

    writeFileSync(
      hooksFile(),
      JSON.stringify({
        version: 1,
        hooks: {
          UserPromptSubmit: [
            {
              hooks: [
                {
                  type: 'command',
                  command: 'node',
                  args: ['-e', "process.stdout.write('user:' + process.platform)"],
                },
              ],
            },
          ],
        },
      }),
      'utf8',
    )
    reloadUserHooks()

    const userOutcome = await dispatch(
      'UserPromptSubmit',
      { hook_event_name: 'UserPromptSubmit', prompt: 'hello' },
      context(),
    )

    expect(userOutcome.additionalContext.join('\n')).toContain(`user:${process.platform}`)
  }, 90_000)
})
