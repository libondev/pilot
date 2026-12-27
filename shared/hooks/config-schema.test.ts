import { describe, expect, it } from 'vite-plus/test'
import { AppError } from '../core/app-error.js'
import { parseHooksDraft, parseHooksFile } from './config-schema.js'

/**
 * The file is hand-written and another client may have written it, so a bad entry is dropped with a
 * warning while a bad shape is an error the page can explain. These cases pin that split down before
 * the parser is rewritten around a schema.
 */
describe('parseHooksFile', () => {
  it('reads a whole file', () => {
    const { config, warnings } = parseHooksFile({
      version: 1,
      hooks: {
        PreToolUse: [
          {
            matcher: 'bash',
            hooks: [
              {
                type: 'command',
                command: 'lint.sh',
                args: ['--fix'],
                shell: 'bash',
                timeout: 5,
                once: true,
                onFailure: 'block',
                statusMessage: 'linting',
                if: 'tool.name == "bash"',
              },
            ],
          },
        ],
      },
    })

    expect(warnings).toEqual([])
    expect(config.hooks.PreToolUse).toMatchObject([
      {
        matcher: 'bash',
        source: 'user',
        id: 'user:PreToolUse:0',
        hooks: [
          {
            type: 'command',
            command: 'lint.sh',
            args: ['--fix'],
            shell: 'bash',
            timeout: 5,
            once: true,
            onFailure: 'block',
            statusMessage: 'linting',
            if: 'tool.name == "bash"',
          },
        ],
      },
    ])
  })

  it('treats a missing file as empty', () => {
    expect(parseHooksFile(undefined)).toEqual({ config: { version: 1, hooks: {} }, warnings: [] })
  })

  it('rejects a file that is not an object, or a version it does not know', () => {
    expect(() => parseHooksFile('nope')).toThrow()
    expect(() => parseHooksFile({ version: 2 })).toThrow()
    expect(() => parseHooksFile({ hooks: [] })).toThrow()
  })

  it('warns about an unknown event instead of failing the file', () => {
    const { config, warnings } = parseHooksFile({
      hooks: { NotAnEvent: [{ hooks: [{ type: 'command', command: 'x' }] }] },
    })

    expect(warnings).toEqual(['unknown event NotAnEvent'])
    expect(config.hooks).toEqual({})
  })

  it('keeps the groups it understood and warns about the rest', () => {
    const { config, warnings } = parseHooksFile({
      hooks: {
        Stop: [
          'not a group',
          { hooks: 'not an array' },
          { hooks: [{ type: 'command' }, { type: 'http', url: 'https://example.test' }] },
        ],
      },
    })

    expect(warnings).toEqual([
      'Stop[0]: group is not an object',
      'Stop[1]: hooks must be an array',
      'Stop[2][0]: unsupported handler',
    ])
    expect(config.hooks.Stop).toMatchObject([
      { id: 'user:Stop:2', hooks: [{ type: 'http', url: 'https://example.test' }] },
    ])
  })

  it('drops a group whose handlers were all unsupported', () => {
    const { config } = parseHooksFile({ hooks: { Stop: [{ hooks: [{ type: 'nope' }] }] } })

    expect(config.hooks.Stop).toBeUndefined()
  })

  it('reads all four handler kinds', () => {
    const { config, warnings } = parseHooksFile({
      hooks: {
        SessionStart: [
          {
            hooks: [
              { type: 'command', command: 'a' },
              { type: 'http', url: 'https://e.test', headers: { a: 'b' }, allowedEnvVars: ['K'] },
              { type: 'mcp_tool', server: 's', tool: 't', input: { x: 1 } },
              { type: 'agent', prompt: 'p', model: 'm' },
            ],
          },
        ],
      },
    })

    expect(warnings).toEqual([])
    expect(config.hooks.SessionStart?.[0]?.hooks).toEqual([
      { type: 'command', command: 'a' },
      { type: 'http', url: 'https://e.test', headers: { a: 'b' }, allowedEnvVars: ['K'] },
      { type: 'mcp_tool', server: 's', tool: 't', input: { x: 1 } },
      { type: 'agent', prompt: 'p', model: 'm' },
    ])
  })

  it('ignores a timeout that is not a number or is negative, and a shell it cannot run', () => {
    const { config } = parseHooksFile({
      hooks: {
        Stop: [
          {
            hooks: [
              { type: 'command', command: 'a', timeout: -1, shell: 'zsh' },
              { type: 'command', command: 'b', timeout: 'soon' },
            ],
          },
        ],
      },
    })

    expect(config.hooks.Stop?.[0]?.hooks).toEqual([
      { type: 'command', command: 'a' },
      { type: 'command', command: 'b' },
    ])
  })

  it('keeps a group id it was given and generates one when it was not', () => {
    const { config } = parseHooksFile({
      hooks: {
        Stop: [
          { id: 'mine', hooks: [{ type: 'command', command: 'a' }] },
          { id: '  ', hooks: [{ type: 'command', command: 'b' }] },
        ],
      },
    })

    expect(config.hooks.Stop?.map((group) => group.id)).toEqual(['mine', 'user:Stop:1'])
  })

  it('names the source it was read for', () => {
    const { config } = parseHooksFile(
      { hooks: { Stop: [{ hooks: [{ type: 'command', command: 'a' }] }] } },
      'project',
    )

    expect(config.hooks.Stop?.[0]).toMatchObject({ source: 'project', id: 'project:Stop:0' })
  })

  // A field that decides what runs rejects the handler: running without the arguments the user wrote
  // is doing the wrong thing quietly, which is worse than not running at all
  it('rejects a handler whose run fields cannot be read', () => {
    const { config, warnings } = parseHooksFile({
      hooks: {
        Stop: [
          {
            hooks: [
              { type: 'command', command: 'a', args: ['x', 2] },
              { type: 'http', url: 'u', headers: { a: 1 } },
              { type: 'http', url: 'v', allowedEnvVars: ['K', 2] },
              { type: 'mcp_tool', server: 's', tool: 't', input: [1] },
              { type: 'command', command: 'c', if: 5 },
              { type: 'command', command: 'ok' },
            ],
          },
        ],
      },
    })

    expect(config.hooks.Stop?.[0]?.hooks).toEqual([{ type: 'command', command: 'ok' }])
    expect(warnings).toEqual([
      'Stop[0][0]: unsupported handler',
      'Stop[0][1]: unsupported handler',
      'Stop[0][2]: unsupported handler',
      'Stop[0][3]: unsupported handler',
      'Stop[0][4]: unsupported handler',
    ])
  })

  // A modifier costs its own field and a line in the warnings; the hook still runs
  it('keeps a handler whose modifier fields cannot be read, and says which', () => {
    const { config, warnings } = parseHooksFile({
      hooks: {
        Stop: [
          {
            hooks: [
              { type: 'command', command: 'a', async: false, shell: 'zsh', timeout: 'soon' },
              { type: 'agent', prompt: 'p', model: '' },
              { type: 'command', command: 'b', onFailure: 'nope', statusMessage: '', once: 'yes' },
            ],
          },
        ],
      },
    })

    expect(config.hooks.Stop?.[0]?.hooks).toEqual([
      { type: 'command', command: 'a' },
      { type: 'agent', prompt: 'p' },
      { type: 'command', command: 'b' },
    ])
    expect(warnings.sort()).toEqual(
      [
        'Stop[0][0].async: unreadable value ignored',
        'Stop[0][0].shell: unreadable value ignored',
        'Stop[0][0].timeout: unreadable value ignored',
        'Stop[0][1].model: unreadable value ignored',
        'Stop[0][2].onFailure: unreadable value ignored',
        'Stop[0][2].statusMessage: unreadable value ignored',
        'Stop[0][2].once: unreadable value ignored',
      ].sort(),
    )
  })

  it('says which part of a group it could not read', () => {
    const warningsOf = (hooks: unknown) => parseHooksFile({ hooks }).warnings

    expect({
      notArray: warningsOf({ Stop: 'nope' }),
      group: warningsOf({ Stop: [[], null, 'x'] }),
      hooks: warningsOf({ Stop: [{ matcher: 'a' }, { hooks: {} }] }),
    }).toEqual({
      notArray: ['Stop: matcher groups must be an array'],
      group: [
        'Stop[0]: group is not an object',
        'Stop[1]: group is not an object',
        'Stop[2]: group is not an object',
      ],
      hooks: ['Stop[0]: hooks must be an array', 'Stop[1]: hooks must be an array'],
    })
  })

  it('reports one code per kind of broken file', () => {
    const codeOf = (value: unknown) => {
      try {
        parseHooksFile(value)

        return 'none'
      } catch (error) {
        return error instanceof AppError ? error.code : 'other'
      }
    }

    expect({
      string: codeOf('nope'),
      array: codeOf([]),
      nullish: codeOf(null),
      version: codeOf({ version: 2 }),
      versionString: codeOf({ version: '1' }),
      hooksArray: codeOf({ hooks: [] }),
      empty: codeOf({}),
    }).toEqual({
      string: 'hooks.config.notObject',
      array: 'hooks.config.notObject',
      nullish: 'hooks.config.notObject',
      version: 'hooks.config.version',
      versionString: 'hooks.config.version',
      hooksArray: 'hooks.config.hooksInvalid',
      empty: 'none',
    })
  })
})

describe('parseHooksDraft', () => {
  it('strips the bookkeeping the file does not keep', () => {
    const draft = parseHooksDraft({
      version: 1,
      hooks: {
        Stop: [{ id: 'x', source: 'project', hooks: [{ type: 'command', command: 'a' }] }],
      },
    })

    expect(draft).toEqual({
      version: 1,
      hooks: { Stop: [{ hooks: [{ type: 'command', command: 'a' }] }] },
    })
  })

  it('rejects a draft that is not an object', () => {
    expect(() => parseHooksDraft([])).toThrow()
  })
})
