import type { NestedCallInput, NestedCallOutcome, ToolDeclaration, ToolHost } from './types.js'
import { pathToFileURL } from 'node:url'
import { describe, expect, it, vi } from 'vite-plus/test'
import { maxToolResultChars } from '../chat-prune.js'
import { renderCodemodePromptHint } from './codemode-discovery.js'
import { codemodeModule, createScriptDeadline, scriptValueOf, unpackedAsarUrl } from './codemode.js'

const makeDeclaration = (overrides: Partial<ToolDeclaration> = {}): ToolDeclaration => ({
  name: 'demo',
  description: 'demo tool',
  parameters: { type: 'object', properties: {} } as unknown as ToolDeclaration['parameters'],
  ...overrides,
})

describe('codemode helpers', () => {
  it('rewrites app.asar URLs to app.asar.unpacked without touching unpacked or dev paths', () => {
    const packed = pathToFileURL(
      '/app/resources/app.asar/node_modules/@earendil-works/pi-codemode/dist/runtime/worker.js',
    ).href
    const alreadyUnpacked = pathToFileURL(
      '/app/resources/app.asar.unpacked/node_modules/@earendil-works/pi-codemode/dist/runtime/worker.js',
    ).href
    const dev = pathToFileURL(
      '/repo/node_modules/@earendil-works/pi-codemode/dist/runtime/worker.js',
    ).href

    expect(unpackedAsarUrl(packed).href).toBe(alreadyUnpacked)
    expect(unpackedAsarUrl(alreadyUnpacked).href).toBe(alreadyUnpacked)
    expect(unpackedAsarUrl(dev).href).toBe(dev)
  })

  it('resolves errored schema-declared calls that carry structured output and rejects others', () => {
    const declaration = makeDeclaration({
      name: 'bash',
      outputSchema: { type: 'object' } as unknown as ToolDeclaration['outputSchema'],
    })

    expect(
      scriptValueOf(declaration, {
        output: 'Command exited with code 2',
        isError: true,
        structured: { output: 'boom', exit_code: 2, truncated: false },
      }),
    ).toEqual({ output: 'boom', exit_code: 2, truncated: false })

    expect(() =>
      scriptValueOf(declaration, {
        output: 'permission denied',
        isError: true,
      }),
    ).toThrow('permission denied')

    const plainTool = makeDeclaration({ name: 'demo' })
    expect(() =>
      scriptValueOf(plainTool, {
        output: '',
        isError: true,
        structured: { code: 'FORBIDDEN' },
      }),
    ).toThrow('{"code":"FORBIDDEN"}')

    expect(
      scriptValueOf(declaration, {
        output: '{"ok":true}',
        isError: false,
        structured: { ok: true },
      }),
    ).toEqual({ ok: true })
  })

  it('pauses the script deadline during approval waits and forwards parent aborts', async () => {
    vi.useFakeTimers()

    try {
      const parent = new AbortController()
      const deadline = createScriptDeadline(100, parent.signal)

      vi.advanceTimersByTime(60)
      expect(deadline.signal.aborted).toBe(false)

      deadline.pause()
      vi.advanceTimersByTime(500)
      expect(deadline.signal.aborted).toBe(false)
      expect(deadline.timedOut).toBe(false)

      deadline.resume()
      vi.advanceTimersByTime(39)
      expect(deadline.signal.aborted).toBe(false)

      vi.advanceTimersByTime(5)
      expect(deadline.signal.aborted).toBe(true)
      expect(deadline.timedOut).toBe(true)
      deadline.dispose()

      const parent2 = new AbortController()
      const deadline2 = createScriptDeadline(1000, parent2.signal)
      parent2.abort(new Error('user stopped'))
      expect(deadline2.signal.aborted).toBe(true)
      expect(deadline2.timedOut).toBe(false)
      deadline2.dispose()
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('codemode execution', () => {
  const makeHost = (
    declarations: ToolDeclaration[],
    callTool: (input: NestedCallInput) => Promise<NestedCallOutcome>,
  ): ToolHost => ({
    cwd: '/work',
    resolvePath: (path) => ({
      path: path,
      location: { connectionId: 'local', path: path },
      note: null,
    }),
    roots: [],
    notify: () => {},
    ask: async () => ({}),
    setTodos: () => {},
    callable: () => declarations,
    callTool,
  })

  it('ranks and limits search without shipping the full descriptions', async () => {
    const declarations = [
      'other',
      'bread',
      'read_more',
      'read',
      'reader',
      'read_all',
      'read_one',
    ].map((name) => makeDeclaration({ name, description: 'Read files. Long instructions.' }))
    const tool = codemodeModule.create(makeHost(declarations, vi.fn()))
    const result = await tool.execute(
      'search',
      {
        code: `
      const hits = await searchTools('READ')
      return [hits.length, hits[0].name, hits[1].name.startsWith('read'), hits[0].description, hits[0].signature]
    `,
      },
      new AbortController().signal,
    )
    const text = result.content[0]?.type === 'text' ? result.content[0].text : ''
    expect(text).toContain('[5,"read",true,"Read files.","read(')
    expect(text).not.toContain('Long instructions')
  })

  it('lists and describes only callable tools with original names and JS aliases', async () => {
    const call = vi.fn()
    const tool = codemodeModule.create(
      makeHost(
        ['remote-find', 'delegate', 'read'].map((name) => makeDeclaration({ name })),
        call,
      ),
    )
    const result = await tool.execute(
      'details',
      {
        code: `
      const entries = await listTools()
      const one = await describeTool('remote_find')
      const batch = await describeTool(['read','remote-find','delegate'])
      return [entries.map(t=>t.name), one.parameters.type, one.signature, batch.map(t=>t.name), batch[2].error]
    `,
      },
      new AbortController().signal,
    )
    const text = result.content[0]?.type === 'text' ? result.content[0].text : ''
    expect(text).toContain('["remote-find","read"],"object","remote_find(')
    expect(text).toContain('["read","remote-find","delegate"],"Unknown tool')
    expect(call).not.toHaveBeenCalled()
  })

  it('shows a corrective signature on unknown names and invalid arguments', async () => {
    const call = vi.fn(async () => ({
      isError: true,
      output: 'Invalid arguments for tool "read": path required',
    }))
    const tool = codemodeModule.create(makeHost([makeDeclaration({ name: 'read' })], call))
    for (const name of ['readFile', 'read']) {
      const result = await tool.execute(
        name,
        { code: `await tools.${name}({})` },
        new AbortController().signal,
      )
      expect(result.isError).toBe(true)
      expect(result.content[0]).toMatchObject({ text: expect.stringContaining('read(args:') })
    }
    expect(call).toHaveBeenCalledTimes(1)
  })

  it('omits non-callable tools from listings and search results', async () => {
    const declarations = [
      makeDeclaration({ name: 'read', description: 'Read a file from disk' }),
      makeDeclaration({ name: 'delegate', description: 'Run a sub-agent' }),
      makeDeclaration({ name: 'ask_user', description: 'Ask the user' }),
      makeDeclaration({ name: 'codemode', description: 'Run JS' }),
      makeDeclaration({ name: 'tool_search', description: 'Search deferred tools' }),
      makeDeclaration({ name: 'pilot_ui', description: 'Drive UI' }),
    ]
    const host = makeHost(declarations, async () => ({ output: 'ok', isError: false }))
    const tool = codemodeModule.create(host)

    const result = await tool.execute(
      'cm-1',
      {
        code: `
          const names = (await listTools()).map((t) => t.name);
          const found = await searchTools('file');
          return { names, found: found.map((t) => t.name), hasDelegate: 'delegate' in tools };
        `,
      },
      new AbortController().signal,
    )

    expect(result.isError).toBeUndefined()
    const text = result.content[0]?.type === 'text' ? result.content[0].text : ''
    expect(text).toContain('"names":["read"]')
    expect(text).toContain('"found":["read"]')
    expect(text).toContain('"hasDelegate":false')
  })

  it('pauses timeout_ms while a nested call waits on approval and caps oversized max_output_tokens', async () => {
    const declarations = [makeDeclaration({ name: 'write', description: 'Write a file' })]
    const host = makeHost(declarations, async (input) => {
      input.onApprovalWait?.(true)
      await new Promise((resolve) => setTimeout(resolve, 1800))
      input.onApprovalWait?.(false)

      return { output: 'x'.repeat(60_000), isError: false }
    })
    const tool = codemodeModule.create(host)

    const result = await tool.execute(
      'cm-2',
      {
        code: [
          '// @options: {"timeout_ms": 1500, "max_output_tokens": 999999}',
          'return await tools.write({ path: "a.txt" });',
        ].join('\n'),
      },
      new AbortController().signal,
    )

    const text = result.content[0]?.type === 'text' ? result.content[0].text : ''
    expect(result.isError, text).toBeUndefined()
    expect(text).toContain('Script completed')
    expect(text.length).toBeLessThanOrEqual(maxToolResultChars)
  })

  it('reports unfinished calls even when the script returned normally', async () => {
    const host = makeHost(
      [makeDeclaration()],
      ({ signal }) =>
        new Promise((resolve) => {
          signal.addEventListener('abort', () => resolve({ output: '', isError: true }))
        }),
    )
    const result = await codemodeModule.create(host).execute(
      'unfinished',
      {
        code: 'tools.demo({}); return "done"',
      },
      new AbortController().signal,
    )
    expect(result.isError).toBe(true)
    expect(result.content[0]).toMatchObject({ text: expect.stringMatching(/cancelled.*demo/i) })
  })

  it('keeps handled failures visible after JSON serialization', async () => {
    const host = makeHost([makeDeclaration()], async () => ({
      output: 'probe failed',
      isError: true,
    }))
    const result = await codemodeModule.create(host).execute(
      'batch',
      {
        code: 'return Promise.allSettled([tools.demo({})])',
      },
      new AbortController().signal,
    )
    expect(result.isError).toBeUndefined()
    expect(result.content[0]).toMatchObject({ text: expect.stringContaining('1 error') })
    expect(result.content[0]).toMatchObject({ text: expect.stringContaining('probe failed') })
  })

  it('exposes text and image return types to scripts', async () => {
    const host = makeHost(
      ['edit', 'read'].map((name) => makeDeclaration({ name })),
      async () => ({ output: '', isError: false }),
    )
    const result = await codemodeModule.create(host).execute(
      'types',
      {
        code: 'return (await describeTool(["edit", "read"])).map(t => t.signature)',
      },
      new AbortController().signal,
    )
    expect(result.content[0]).toMatchObject({ text: expect.stringContaining('Promise<string>') })
    expect(result.content[0]).toMatchObject({ text: expect.stringContaining('images:') })
  })

  it('does not disclose caught errors that the script discarded', async () => {
    const host = makeHost([makeDeclaration()], async () => ({
      output: 'private details',
      isError: true,
    }))
    const result = await codemodeModule.create(host).execute(
      'caught',
      {
        code: 'try { await tools.demo({}) } catch { return { fallback: true } }',
      },
      new AbortController().signal,
    )
    expect(result.isError).toBeUndefined()
    expect(result.content[0]).toMatchObject({ text: expect.stringContaining('{"fallback":true}') })
    expect(result.content[0]).toMatchObject({
      text: expect.not.stringContaining('private details'),
    })
  })

  it('interrupts a running script at its explicit deadline', async () => {
    const tool = codemodeModule.create(makeHost([], async () => ({ output: '', isError: false })))
    const result = await tool.execute(
      'timeout',
      {
        code: '// @options: {"timeout_ms": 200}\nwhile (true) {}',
      },
      AbortSignal.timeout(3000),
    )
    expect(result.isError).toBe(true)
    expect(result.content[0]).toMatchObject({ text: expect.stringContaining('timed out') })
  })

  it('returns worker slots when preparing declarations throws', async () => {
    const host = makeHost([], async () => ({ output: '', isError: false }))
    const broken = codemodeModule.create({
      ...host,
      callable: () => {
        throw new Error('bad schema')
      },
    })
    const args = { code: 'return 42' }
    for (let i = 0; i < 2; i++) {
      const failure = await broken.execute(`broken-${i}`, args, AbortSignal.timeout(2000))
      expect(failure.content[0]).toMatchObject({ text: expect.stringContaining('bad schema') })
    }
    const result = await codemodeModule
      .create(host)
      .execute('healthy', args, AbortSignal.timeout(2000))
    expect(result.content[0]).toMatchObject({ text: expect.stringContaining('42') })
  })

  it('persists store()/load() values across codemode executions', async () => {
    const state: Record<string, unknown> = {}
    const host: ToolHost = {
      ...makeHost([], async () => ({ output: '', isError: false })),
      codemodeStore: {
        read: () => ({ ...state }),
        apply: (writes) => {
          for (const key of writes.delete) {
            delete state[key]
          }

          Object.assign(state, writes.set)
        },
      },
    }
    const tool = codemodeModule.create(host)

    const first = await tool.execute(
      'store-1',
      { code: 'store("items", [1, 2, 3]); store("drop", true); return "saved"' },
      AbortSignal.timeout(5000),
    )
    expect(first.isError).toBeUndefined()
    expect(state).toEqual({ items: [1, 2, 3], drop: true })

    const second = await tool.execute(
      'store-2',
      { code: 'const items = load("items"); store("drop", undefined); return items.length' },
      AbortSignal.timeout(5000),
    )
    expect(second.isError).toBeUndefined()
    expect(second.content[0]).toMatchObject({ text: expect.stringContaining('3') })
    expect(state).toEqual({ items: [1, 2, 3] })
  })

  it('waits for pending MCP namespaces and runs resolved tools through callTool', async () => {
    const called: string[] = []
    const host: ToolHost = {
      ...makeHost([], async (input) => {
        called.push(input.name)

        return { output: 'found docs', isError: false }
      }),
      pendingMcp: () => [{ serverId: 'docs', namespace: 'mcp__docs' }],
      resolvePendingMcpTool: async (serverId, name) => {
        expect(serverId).toBe('docs')
        expect(name).toBe('mcp__docs__search')

        return {
          name: 'mcp__docs__search',
          label: 'search',
          description: 'Search docs',
          parameters: { type: 'object', properties: { q: { type: 'string' } } },
          execute: async () => ({ content: [{ type: 'text', text: 'found docs' }], details: {} }),
        } as unknown as NonNullable<NestedCallInput['tool']>
      },
    }

    const result = await codemodeModule
      .create(host)
      .execute(
        'pending-mcp',
        { code: 'return await tools.mcp__docs__search({ q: "pilot" })' },
        AbortSignal.timeout(5000),
      )

    expect(result.isError).toBeUndefined()
    expect(called).toEqual(['mcp__docs__search'])
    expect(result.content[0]).toMatchObject({ text: expect.stringContaining('found docs') })
  })

  it('resolves bash nonzero exits with structured output in scripts', async () => {
    const bashDecl = makeDeclaration({
      name: 'bash',
      outputSchema: { type: 'object' } as unknown as ToolDeclaration['outputSchema'],
    })
    const host = makeHost([bashDecl], async () => ({
      output: 'Command exited with code 3',
      isError: true,
      structured: { output: 'missing match', exit_code: 3, truncated: false },
    }))

    const result = await codemodeModule.create(host).execute(
      'bash-struct',
      {
        code: 'const r = await tools.bash({ command: "false" }); return r.exit_code + ":" + r.output',
      },
      AbortSignal.timeout(5000),
    )

    expect(result.isError).toBeUndefined()
    expect(result.content[0]).toMatchObject({ text: expect.stringContaining('3:missing match') })
  })

  it('supports api() and describeNamespace() globals and respects callers filter', async () => {
    const host = makeHost(
      [
        makeDeclaration({
          name: 'mcp__docs__search',
          description: 'Search docs.',
          callers: ['tools'],
        }),
        makeDeclaration({
          name: 'model_only',
          description: 'Direct only.',
          callers: ['model'],
        }),
      ],
      async ({ name }) => ({ output: `ran:${name}`, isError: false }),
    )

    const result = await codemodeModule.create(host).execute(
      'api-discovery',
      {
        code: `
          const ns = await describeNamespace('docs');
          const found = await api({ query: 'docs' });
          const direct = await tools.mcp__docs__search({});
          const names = (await listTools()).map((t) => t.name);
          return { ns, found, direct, names };
        `,
      },
      AbortSignal.timeout(5000),
    )

    expect(result.isError).toBeUndefined()
    expect(result.content[0]).toMatchObject({
      text: expect.stringContaining('ran:mcp__docs__search'),
    })
    expect(result.content[0]).toMatchObject({
      text: expect.not.stringContaining('model_only'),
    })
  })

  it('renders codemode prompt section with offeredToolsLine and inlineBudget', () => {
    const bash = makeDeclaration({
      name: 'bash',
      description: 'Run shell command.',
      outputSchema: {
        type: 'object',
        properties: { output: { type: 'string' }, exit_code: { type: 'number' } },
        required: ['output', 'exit_code'],
      } as unknown as ToolDeclaration['outputSchema'],
    })
    const scriptOnly = makeDeclaration({
      name: 'bulk_helper',
      description: 'Summarize many items at once.',
      callers: ['tools'],
    })

    const noInline = renderCodemodePromptHint({
      offered: [bash],
      scriptOnly: [scriptOnly],
      deferred: [],
      inlineBudget: 0,
    })
    const withInline = renderCodemodePromptHint({
      offered: [bash],
      scriptOnly: [scriptOnly],
      deferred: [],
      inlineBudget: 1200,
    })

    expect(noInline).toContain('tools.bash')
    expect(noInline).toContain('bulk_helper')
    expect(noInline).not.toContain('Summarize many items at once.')
    expect(withInline).toContain('Summarize many items at once.')
  })
})
