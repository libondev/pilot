import type { ConnectionState } from '../../../shared/workspace/connections.js'
import type { WorkspaceBackend, WorkspaceFs, WriteFileOptions } from '../workspace/types.js'
import type { AgentToolResult } from '@earendil-works/pi-agent-core'
import { describe, expect, it } from 'vite-plus/test'
import { RemoteError } from '../workspace/protocol.js'
import {
  createRemoteEditTool,
  createRemoteReadTool,
  createRemoteWriteTool,
  remotePathOf,
} from './remote-file-tools.js'

const connectionId = 'ssh:test'
const cwd = '/home/tester/project'
const pathOf = (name: string) => `${cwd}/${name}`

const textOf = (result: AgentToolResult<any>) =>
  result.content
    .filter((block): block is { type: 'text'; text: string } => block.type === 'text')
    .map((block) => block.text)
    .join('\n')

const readyState: ConnectionState = {
  state: 'ready',
  home: '/home/tester',
  platform: 'linux',
  arch: 'amd64',
  helperVersion: '0.2.0',
}

type Calls = {
  readFile: string[]
  readRange: { path: string; offset: number; length: number }[]
  writeFile: { path: string; content: Buffer; options: WriteFileOptions }[]
  mkdir: string[]
}

const newCalls = (): Calls => ({ readFile: [], readRange: [], writeFile: [], mkdir: [] })

const fakeBackend = (fs: Partial<WorkspaceFs> = {}, calls: Calls = newCalls()): WorkspaceBackend =>
  ({
    connectionId,
    fs: {
      stat: async () => ({ type: 'file', size: 0, mode: 0o644, mtimeMs: 0 }),
      exists: async () => false,
      list: async () => [],
      readFile: async (location) => {
        calls.readFile.push(location.path)
        throw new RemoteError('unsupported', 'readFile was not expected')
      },
      readRange: async (location, offset, length) => {
        calls.readRange.push({ path: location.path, offset, length })
        return Buffer.alloc(0)
      },
      writeFile: async (location, content, options = {}) => {
        calls.writeFile.push({ path: location.path, content, options })
        return { mode: options.createMode ?? 0o644 }
      },
      mkdir: async (location) => {
        calls.mkdir.push(location.path)
      },
      remove: async () => undefined,
      rename: async () => undefined,
      chmod: async () => undefined,
      realpath: async (location) => location.path,
      ...fs,
    } as WorkspaceFs,
    exec: {} as WorkspaceBackend['exec'],
    status: () => readyState,
    ensure: async () => readyState,
    subscribe: () => () => undefined,
    dispose: async () => undefined,
  }) as WorkspaceBackend

const rangeBackend = (data: Buffer, reads: string[] = []) =>
  fakeBackend({
    readFile: async (location) => {
      reads.push(location.path)
      throw new RemoteError('unsupported', 'readFile should not stream text')
    },
    readRange: async (_location, offset, length) => data.subarray(offset, offset + length),
  })

const readTool = (backend: WorkspaceBackend) => createRemoteReadTool({ connectionId, backend, cwd })
const writeTool = (backend: WorkspaceBackend) =>
  createRemoteWriteTool({ connectionId, backend, cwd })
const editTool = (backend: WorkspaceBackend) => createRemoteEditTool({ connectionId, backend, cwd })

describe('remote file tools', () => {
  it('maps host-resolved paths back to POSIX remote paths', () => {
    expect(remotePathOf('E:\\home\\tester\\project\\a.txt')).toBe(pathOf('a.txt'))
    expect(remotePathOf('c:\\home\\tester\\file.txt')).toBe('/home/tester/file.txt')
    expect(remotePathOf('/home/tester/project/a.txt')).toBe('/home/tester/project/a.txt')
  })

  it('streams text reads through readRange without whole-file readFile', async () => {
    const data = Buffer.from('hello\nworld\n')
    const reads: string[] = []
    const backend = rangeBackend(data, reads)
    const result = await readTool(backend).execute('call-1', { path: pathOf('a.txt') })

    expect(textOf(result)).toBe('hello\nworld\n')
    expect(reads).toEqual([])
  })

  it('summarizes binary files and rejects them on edit', async () => {
    const raw = Buffer.from([0x61, 0x00, 0x62, 0x0a])
    const backend = rangeBackend(raw)
    const result = await readTool(backend).execute('call-1', { path: pathOf('bin.dat') })

    expect(textOf(result)).toContain(`Binary file: ${pathOf('bin.dat')}`)
    expect(textOf(result)).toContain('4 bytes')
    expect(textOf(result)).toContain('contains NUL byte at offset 1')
    expect(result.structuredContent).toBe(textOf(result))

    const editBackend = fakeBackend({
      stat: async () => ({ type: 'file', size: raw.length, mode: 0o644, mtimeMs: 0 }),
      readFile: async () => raw,
    })
    const edit = createRemoteEditTool({
      connectionId,
      backend: editBackend,
      cwd,
    })

    await expect(
      edit.execute('call-2', {
        path: pathOf('bin.dat'),
        edits: [{ oldText: 'a', newText: 'b' }],
      }),
    ).rejects.toThrow(/file is binary.*NUL byte at offset 1/)
  })

  it('appends an encoding warning for non-UTF-8 reads and rejects edits', async () => {
    const raw = Buffer.from([0xd6, 0xd0, 0xce, 0xc4])
    const backend = rangeBackend(raw)
    const result = await readTool(backend).execute('call-1', { path: pathOf('gbk.txt') })

    expect(textOf(result)).toContain('Encoding warning')
    expect(textOf(result)).toContain('not valid UTF-8')

    const editBackend = fakeBackend({
      stat: async () => ({ type: 'file', size: raw.length, mode: 0o644, mtimeMs: 0 }),
      readFile: async () => raw,
    })

    await expect(
      editTool(editBackend).execute('call-2', {
        path: pathOf('gbk.txt'),
        edits: [{ oldText: 'a', newText: 'b' }],
      }),
    ).rejects.toThrow(/encoding is .*not UTF-8/i)
  })

  it('maps an aborted remote read to Operation aborted', async () => {
    const backend = fakeBackend({
      readRange: async () => {
        throw new RemoteError('aborted', 'read aborted')
      },
    })

    await expect(readTool(backend).execute('call-1', { path: pathOf('a.txt') })).rejects.toThrow(
      'Operation aborted',
    )
  })

  it('enforces the 64 MiB streamed read cap', async () => {
    const chunk = Buffer.alloc(2 * 1024 * 1024, 'a')
    const backend = fakeBackend({
      readRange: async () => chunk,
    })

    await expect(readTool(backend).execute('call-1', { path: pathOf('huge.txt') })).rejects.toThrow(
      /File is larger than 67108864 bytes/,
    )
  }, 20_000)

  it('preserves BOM and CRLF when writing an existing UTF-8 file', async () => {
    const calls = newCalls()
    const existing = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('a\r\nb\r\n')])
    const backend = fakeBackend({ readFile: async () => existing }, calls)

    const result = await writeTool(backend).execute('call-1', {
      path: pathOf('win.txt'),
      content: 'x\ny\n',
    })

    expect(textOf(result)).toBe(`Successfully wrote to ${pathOf('win.txt')}`)
    expect(calls.mkdir).toEqual([cwd])
    expect(calls.writeFile[0]?.path).toBe(pathOf('win.txt'))
    expect(calls.writeFile[0]?.content.toString('utf8')).toBe('\ufeffx\r\ny\r\n')
    expect(calls.writeFile[0]?.options.createMode).toBe(0o644)
  })

  it('creates new shebang files with 0755 and blocks garbled non-UTF-8 overwrites', async () => {
    const calls = newCalls()
    const backend = fakeBackend(
      {
        readFile: async () => {
          throw new RemoteError('not_found', 'missing')
        },
      },
      calls,
    )

    await writeTool(backend).execute('call-1', {
      path: pathOf('run.sh'),
      content: '#!/bin/sh\necho hi\n',
    })
    expect(calls.writeFile[0]?.options.createMode).toBe(0o755)

    const legacy = Buffer.from([0xff, 0xfe, 0x61, 0x00])
    const legacyBackend = fakeBackend({ readFile: async () => legacy })

    await expect(
      writeTool(legacyBackend).execute('call-2', {
        path: pathOf('utf16.txt'),
        content: 'bad \ufffd content',
      }),
    ).rejects.toThrow(/Refusing to overwrite .*UTF-16LE/)

    const clean = await writeTool(legacyBackend).execute('call-3', {
      path: pathOf('utf16.txt'),
      content: 'clean',
    })
    expect(textOf(clean)).toContain('Encoding note: overwrote existing UTF-16LE file as UTF-8')
  })

  it('edits with CRLF/BOM preservation, indentation repair and access errors', async () => {
    const calls = newCalls()
    const source = Buffer.concat([
      Buffer.from([0xef, 0xbb, 0xbf]),
      Buffer.from('function f() {\n    const x = 1\n}\n'),
    ])
    const backend = fakeBackend(
      {
        stat: async () => ({ type: 'file', size: source.length, mode: 0o644, mtimeMs: 0 }),
        readFile: async () => source,
      },
      calls,
    )

    const result = await editTool(backend).execute('call-1', {
      path: pathOf('indent.ts'),
      edits: [
        {
          oldText: '      const x = 1',
          newText: '      const x = 2',
        },
      ],
    })

    expect(textOf(result)).toContain('Successfully replaced 1 block(s)')
    expect(textOf(result)).toContain('line 2 after ignoring leading indentation')
    expect(calls.writeFile[0]?.options.preserveMode).toBe(true)
    expect(calls.writeFile[0]?.content.toString('utf8')).toBe(
      '\ufefffunction f() {\n    const x = 2\n}\n',
    )

    const missingBackend = fakeBackend({
      stat: async () => {
        throw new RemoteError('not_found', 'gone')
      },
    })
    await expect(
      editTool(missingBackend).execute('call-2', {
        path: pathOf('missing.txt'),
        edits: [{ oldText: 'a', newText: 'b' }],
      }),
    ).rejects.toThrow(`Could not edit file: ${pathOf('missing.txt')}. Error code: ENOENT.`)
  })

  it('rejects edits when the call signal is already aborted', async () => {
    const backend = fakeBackend({})
    const controller = new AbortController()
    controller.abort()

    await expect(
      editTool(backend).execute(
        'call-1',
        { path: pathOf('a.txt'), edits: [{ oldText: 'a', newText: 'b' }] },
        controller.signal,
      ),
    ).rejects.toThrow('Operation aborted')
  })
})
