import type { NestedCallInput, NestedCallOutcome, ToolDeclaration, ToolHost } from './types.js'
import { pathToFileURL } from 'node:url'
import { describe, expect, it, vi } from 'vite-plus/test'
import { maxToolResultChars } from '../chat-prune.js'
import {
  codemodeModule,
  createScriptDeadline,
  sampleOf,
  scriptValueOf,
  unpackedAsarUrl,
} from './codemode.js'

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

  it('rejects errored calls even when structuredContent and outputSchema are present', () => {
    const declaration = makeDeclaration({
      name: 'mcp_query',
      outputSchema: { type: 'object' } as unknown as ToolDeclaration['outputSchema'],
    })

    expect(() =>
      scriptValueOf(declaration, {
        output: 'permission denied',
        isError: true,
        structured: { code: 'FORBIDDEN' },
      }),
    ).toThrow('permission denied')

    expect(() =>
      scriptValueOf(declaration, {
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

  it('does not collide cached samples when tools share a parameters schema or update metadata', () => {
    const sharedParams = {
      type: 'object',
      properties: {},
    } as unknown as ToolDeclaration['parameters']
    const render = vi.fn(
      (tool: { name: string; description: string; outputSchema?: Record<string, unknown> }) =>
        `${tool.name}:${tool.description}:${Boolean(tool.outputSchema)}`,
    )

    const a = makeDeclaration({ name: 'tool_a', description: 'first', parameters: sharedParams })
    const b = makeDeclaration({ name: 'tool_b', description: 'second', parameters: sharedParams })

    expect(sampleOf(a, render)).toBe('tool_a:first:false')
    expect(sampleOf(b, render)).toBe('tool_b:second:false')
    expect(sampleOf(a, render)).toBe('tool_a:first:false')
    expect(render).toHaveBeenCalledTimes(2)

    const aUpdated = makeDeclaration({
      name: 'tool_a',
      description: 'first v2',
      parameters: sharedParams,
    })
    expect(sampleOf(aUpdated, render)).toBe('tool_a:first v2:false')
    expect(render).toHaveBeenCalledTimes(3)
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
    resolvePath: (path) => ({ path, note: null }),
    roots: [],
    notify: () => {},
    ask: async () => ({}),
    setTodos: () => {},
    callable: () => declarations,
    callTool,
  })

  it('omits non-callable tools from ALL_TOOLS and exposes working searchTools()', async () => {
    const declarations = [
      makeDeclaration({ name: 'read', description: 'Read a file from disk' }),
      makeDeclaration({ name: 'worker', description: 'Run a sub-agent' }),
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
          const names = ALL_TOOLS.map((t) => t.name);
          const found = await searchTools('file');
          return { names, found: found.map((t) => t.name), hasWorker: 'worker' in tools };
        `,
      },
      new AbortController().signal,
    )

    expect(result.isError).toBeUndefined()
    const text = result.content[0]?.type === 'text' ? result.content[0].text : ''
    expect(text).toContain('"names":["read"]')
    expect(text).toContain('"found":["read"]')
    expect(text).toContain('"hasWorker":false')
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
})
