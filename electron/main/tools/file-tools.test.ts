import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vite-plus/test'
import {
  diagnoseNotFound,
  findOccurrenceLines,
  normalizeEditArgs,
  notFoundEditIndex,
  repairIndentation,
} from './edit-diagnostics.js'
import { ByteSample, inspectTextBytes, preserveExistingFormat } from './file-encoding.js'
import { createPilotEditTool, createPilotReadTool, createPilotWriteTool } from './file-tools.js'

const textOf = (result: { content: { type: string; text?: string }[] }) =>
  result.content
    .filter((block) => block.type === 'text')
    .map((block) => block.text ?? '')
    .join('\n')

describe('file-encoding', () => {
  it('accepts valid UTF-8 and rejects GBK bytes', () => {
    expect(inspectTextBytes(Buffer.from('hello 中文\n', 'utf-8'))).toEqual({ kind: 'utf8' })
    // GBK bytes for "中文" (D6 D0 CE C4)
    expect(inspectTextBytes(Buffer.from([0xd6, 0xd0, 0xce, 0xc4])).kind).toBe('non-utf8')
  })

  it('detects binary NUL bytes even when the surrounding bytes are valid UTF-8', () => {
    const terminfoLike = Buffer.from([0x1a, 0x01, 0x2c, 0x00, 0x61, 0x62, 0x63])

    expect(inspectTextBytes(terminfoLike)).toEqual({ kind: 'binary', nulOffset: 3 })
  })

  it('identifies UTF-16 and UTF-32 BOMs before NUL scanning', () => {
    expect(inspectTextBytes(Buffer.from([0xff, 0xfe, 0x61, 0x00]))).toEqual({
      kind: 'non-utf8',
      label: 'UTF-16LE',
    })
    expect(inspectTextBytes(Buffer.from([0xfe, 0xff, 0x00, 0x61]))).toEqual({
      kind: 'non-utf8',
      label: 'UTF-16BE',
    })
    expect(inspectTextBytes(Buffer.from([0xff, 0xfe, 0x00, 0x00]))).toEqual({
      kind: 'non-utf8',
      label: 'UTF-32LE',
    })
    expect(inspectTextBytes(Buffer.from([0x00, 0x00, 0xfe, 0xff]))).toEqual({
      kind: 'non-utf8',
      label: 'UTF-32BE',
    })
  })

  it('ignores a split trailing UTF-8 sequence when reading a truncated sample', () => {
    const full = Buffer.from('abc中', 'utf-8')
    const split = full.subarray(0, full.length - 1)

    expect(inspectTextBytes(split, false).kind).toBe('non-utf8')
    expect(inspectTextBytes(split, true).kind).toBe('utf8')
  })

  it('samples streamed chunks without needing a second read', () => {
    const sample = new ByteSample()
    sample.push(Buffer.from('hello '))
    sample.push(Buffer.from([0xd6, 0xd0, 0xce, 0xc4]))

    expect(sample.inspect()?.kind).toBe('non-utf8')
  })

  it('preserves UTF-8 BOM and dominant CRLF line endings including mixed input breaks', () => {
    const existing = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('a\r\nb\r\n')])

    expect(preserveExistingFormat(existing, 'x\ny\n')).toBe('\ufeffx\r\ny\r\n')
    expect(preserveExistingFormat(existing, 'x\r\ny\nz\r\n')).toBe('\ufeffx\r\ny\r\nz\r\n')
  })

  it('keeps mostly-LF files as LF even if one stray CRLF exists', () => {
    const existing = Buffer.from('1\n2\n3\n4\r\n5\n')

    expect(preserveExistingFormat(existing, 'a\nb\n')).toBe('a\nb\n')
  })

  it('does not inject a BOM when clearing a file to empty string', () => {
    const existing = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('a\r\n')])

    expect(preserveExistingFormat(existing, '')).toBe('')
  })

  it('leaves LF files without BOM untouched', () => {
    expect(preserveExistingFormat(Buffer.from('a\nb\n'), 'x\ny\n')).toBe('x\ny\n')
  })
})

describe('edit-diagnostics', () => {
  it('returns 1-based starting lines for duplicate matches', () => {
    expect(findOccurrenceLines('a\nfoo\nb\nfoo\nc\nfoo\n', 'foo')).toEqual([2, 4, 6])
  })

  it('normalizes stringified edits, single objects, top-level fields and oldString/newString aliases', () => {
    const raw = { path: 'a.txt', edits: JSON.stringify([{ oldString: 'a', newString: 'b' }]) }

    expect(normalizeEditArgs(raw)).toEqual({
      path: 'a.txt',
      edits: [{ oldText: 'a', newText: 'b' }],
    })
    // Caller object stays unmutated.
    expect(typeof raw.edits).toBe('string')

    expect(normalizeEditArgs({ path: 'a.txt', oldString: 'x', newString: 'y' })).toEqual({
      path: 'a.txt',
      edits: [{ oldText: 'x', newText: 'y' }],
    })
  })

  it('reports indentation mismatches with exact line and whitespace details', () => {
    const content = 'function run() {\n    const count = 1\n    return count\n}\n'
    const hint = diagnoseNotFound(content, '  const count = 1\n  return count')

    expect(hint).toContain('different indentation at line(s) 2')
    expect(hint).toContain('file has 4 spaces, oldText has 2 spaces')
  })

  it('reports tabs vs spaces indentation differences', () => {
    const content = '\tconst x = 1\n'
    const hint = diagnoseNotFound(content, '  const x = 1')

    expect(hint).toContain('file has 1 tab, oldText has 2 spaces')
  })

  it('reports closest match snippet when content differs slightly', () => {
    const content = 'const alpha = 1\nconst betaValue = 42\nconst gamma = 3\n'
    const hint = diagnoseNotFound(content, 'const betaValue = 41')

    expect(hint).toContain('Closest match at line 2')
    expect(hint).toContain('2: const betaValue = 42')
  })

  it('returns null when nothing in the file resembles oldText', () => {
    const content = 'const alpha = 1\nconst beta = 2\n'

    expect(diagnoseNotFound(content, 'completely unrelated zzzzz')).toBeNull()
  })

  it('repairs a unique indentation mismatch and shifts newText to the file indentation', () => {
    expect(
      repairIndentation(
        'function f() {\n    const x = 1\n    return x\n}\n',
        '  const x = 1\n  return x',
        '  const x = 2\n  return x + 1',
      ),
    ).toEqual({
      oldText: '    const x = 1\n    return x',
      newText: '    const x = 2\n    return x + 1',
      line: 2,
    })

    expect(repairIndentation('  const x = 1\n', '      const x = 1', '      const x = 2')).toEqual({
      oldText: '  const x = 1',
      newText: '  const x = 2',
      line: 1,
    })
  })

  it('leaves ambiguous matches and incompatible whitespace to the diagnostics', () => {
    expect(
      repairIndentation('  const x = 1\n    const x = 1\n', '    const x = 1', '    const x = 2'),
    ).toBeNull()
    expect(
      repairIndentation('function f() {\n\tconst x = 1\n}\n', '  const x = 1', '  const x = 2'),
    ).toBeNull()
  })

  it('finds the failing edit index in both error shapes', () => {
    expect(notFoundEditIndex('Could not find edits[1] in a.ts.')).toBe(1)
    expect(notFoundEditIndex('Could not find the exact text in a.ts.')).toBe(0)
    expect(notFoundEditIndex('Found 2 occurrences of the text in a.ts.')).toBeNull()
  })
})

describe('pilot file tools', () => {
  let dir: string

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'pilot-file-tools-'))
  })

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  it('rejects editing a GBK file with an encoding error and leaves its bytes intact', async () => {
    const file = join(dir, 'gbk.txt')
    // "key=1\n" followed by GBK bytes for "中文"
    const raw = Buffer.concat([Buffer.from('key=1\n'), Buffer.from([0xd6, 0xd0, 0xce, 0xc4])])
    writeFileSync(file, raw)

    const edit = createPilotEditTool(dir)

    await expect(
      edit.execute('call-1', {
        path: file,
        edits: [{ oldText: 'key=1', newText: 'key=2' }],
      }),
    ).rejects.toThrow(/encoding.*not UTF-8/i)

    expect(readFileSync(file)).toEqual(raw)
  })

  it('rejects editing a valid-UTF-8 binary file containing NUL bytes and summarizes it on read', async () => {
    const file = join(dir, 'xterm.ti')
    const raw = Buffer.concat([
      Buffer.from([0x1a, 0x01, 0x2c, 0x00, 0x00]),
      Buffer.from('xterm+focus|focus-in/out\n'),
    ])
    writeFileSync(file, raw)

    const read = createPilotReadTool(dir)
    const readResult = await read.execute('call-1', { path: file })

    expect(textOf(readResult)).toContain('Binary file:')
    expect(textOf(readResult)).toContain('contains NUL byte at offset 3')
    expect(textOf(readResult)).not.toContain('xterm+focus')
    expect(readResult.structuredContent).toContain('contains NUL byte at offset 3')

    const edit = createPilotEditTool(dir)

    await expect(
      edit.execute('call-2', {
        path: file,
        edits: [{ oldText: 'xterm+focus', newText: 'changed' }],
      }),
    ).rejects.toThrow(/file is binary.*NUL byte at offset 3/)

    expect(readFileSync(file)).toEqual(raw)
  })

  it('appends an encoding warning to content and structuredContent when reading a non-UTF-8 file', async () => {
    const file = join(dir, 'gbk.txt')
    writeFileSync(file, Buffer.from([0xd6, 0xd0, 0xce, 0xc4]))

    const read = createPilotReadTool(dir)
    const result = await read.execute('call-1', { path: file })

    expect(textOf(result)).toContain('Encoding warning')
    expect(textOf(result)).toContain('not valid UTF-8')
    expect(result.structuredContent).toContain('Encoding warning')
  })

  it('does not warn when reading a valid UTF-8 file and isolates concurrent reads', async () => {
    const utf8 = join(dir, 'ok.txt')
    const gbk = join(dir, 'bad.txt')
    writeFileSync(utf8, 'hello 中文\n', 'utf-8')
    writeFileSync(gbk, Buffer.from([0xd6, 0xd0, 0xce, 0xc4]))

    const read = createPilotReadTool(dir)
    const [okResult, badResult] = await Promise.all([
      read.execute('call-ok', { path: 'ok.txt' }),
      read.execute('call-bad', { path: 'bad.txt' }),
    ])

    expect(textOf(okResult)).not.toContain('Encoding warning')
    expect(textOf(badResult)).toContain('Encoding warning')
  })

  it('notes fuzzy matching with line numbers and accurate matching-only wording', async () => {
    const file = join(dir, 'trail.txt')
    writeFileSync(file, 'alpha  \nbeta\ngamma  \n', 'utf-8')

    const edit = createPilotEditTool(dir)
    const fuzzySingle = await edit.execute('call-1', {
      path: file,
      edits: [{ oldText: 'alpha\n', newText: 'ALPHA\n' }],
    })

    expect(textOf(fuzzySingle)).toContain('matched line 1 via fuzzy matching')
    expect(textOf(fuzzySingle)).toContain('ignored when matching')
    expect(textOf(fuzzySingle)).not.toContain('lines were normalized')

    const fuzzyMulti = await edit.execute('call-2', {
      path: file,
      edits: [
        { oldText: 'beta\n', newText: 'BETA\n' },
        { oldText: 'gamma\n', newText: 'GAMMA\n' },
      ],
    })

    expect(textOf(fuzzyMulti)).toContain('matched line 3 via fuzzy matching')

    const exactResult = await edit.execute('call-3', {
      path: file,
      edits: [{ oldText: 'BETA\n', newText: 'beta2\n' }],
    })

    expect(textOf(exactResult)).not.toContain('fuzzy matching')
  })

  it('executes edit with stringified edits, top-level oldText/newText, and oldString/newString aliases', async () => {
    const file = join(dir, 'compat.txt')
    writeFileSync(file, 'a\nb\nc\n', 'utf-8')

    const edit = createPilotEditTool(dir)

    await edit.execute('call-1', {
      path: file,
      edits: JSON.stringify([{ oldString: 'a', newString: 'A' }]) as any,
    })
    await edit.execute('call-2', {
      path: file,
      oldText: 'b',
      newText: 'B',
    } as any)
    await edit.execute('call-3', {
      path: file,
      oldString: 'c',
      newString: 'C',
    } as any)

    expect(readFileSync(file, 'utf-8')).toBe('A\nB\nC\n')
  })

  it('edits text whose leading indentation differs from the file and re-indents newText', async () => {
    const file = join(dir, 'auto-indent.ts')
    writeFileSync(file, 'function f() {\n    const x = 1\n    return x + 1\n}\n', 'utf-8')

    const edit = createPilotEditTool(dir)
    const result = await edit.execute('call-1', {
      path: file,
      edits: [
        {
          oldText: '  const x = 1\n  return x + 1',
          newText: '  const x = 2\n  return x + 2',
        },
      ],
    })

    expect(readFileSync(file, 'utf-8')).toBe(
      'function f() {\n    const x = 2\n    return x + 2\n}\n',
    )
    expect(textOf(result)).toContain('line 2 after ignoring leading indentation')
    expect(textOf(result)).toContain('re-indented to the file')
  })

  it('attaches indentation and closest-match diagnostics when edit cannot find oldText', async () => {
    const file = join(dir, 'indent.ts')
    writeFileSync(
      file,
      'function a() {\n    const x = 1\n}\nfunction b() {\n   const x = 1\n}\n',
      'utf-8',
    )

    const edit = createPilotEditTool(dir)
    const indented = await edit
      .execute('call-1', {
        path: file,
        edits: [{ oldText: '      const x = 1', newText: '  const x = 2' }],
      })
      .then(
        () => '',
        (error: Error) => error.message,
      )

    expect(indented).toMatch(/different indentation at line\(s\) 2, 5/)
    expect(indented).toContain('line 2: file has 4 spaces, oldText has 6 spaces')
    expect(indented).toContain('2:     const x = 1')

    await expect(
      edit.execute('call-2', {
        path: file,
        edits: [{ oldText: '    const x = 99', newText: '    const x = 2' }],
      }),
    ).rejects.toThrow(/Closest match at line 2/)
  })

  it('includes line numbers for single, multi-edit, and concurrent duplicate errors', async () => {
    const fileA = join(dir, 'a.txt')
    const fileB = join(dir, 'b.txt')
    writeFileSync(fileA, 'one\ntwo\nrepeat\nthree\nrepeat\n', 'utf-8')
    writeFileSync(fileB, '1\n2\n3\ndup\n4\ndup\n', 'utf-8')

    const edit = createPilotEditTool(dir)

    const [resultA, resultB] = await Promise.allSettled([
      edit.execute('call-a', {
        path: 'a.txt',
        edits: [
          { oldText: 'one', newText: 'ONE' },
          { oldText: 'repeat', newText: 'changed' },
        ],
      }),
      edit.execute('call-b', {
        path: 'b.txt',
        edits: [{ oldText: 'dup', newText: 'two' }],
      }),
    ])

    expect(resultA.status === 'rejected' ? resultA.reason.message : '').toMatch(
      /edits\[1\].*at lines 3, 5/,
    )
    expect(resultB.status === 'rejected' ? resultB.reason.message : '').toMatch(/at lines 4, 6/)
    // Atomic: the first edit on fileA was not written when the second failed.
    expect(readFileSync(fileA, 'utf-8')).toBe('one\ntwo\nrepeat\nthree\nrepeat\n')
  })

  it('uses a direct message when replacement produces identical content', async () => {
    const file = join(dir, 'same.txt')
    writeFileSync(file, 'hello\n', 'utf-8')

    const edit = createPilotEditTool(dir)

    await expect(
      edit.execute('call-1', {
        path: file,
        edits: [{ oldText: 'hello', newText: 'hello' }],
      }),
    ).rejects.toThrow(/Ensure newText differs from oldText/)
  })

  it('preserves CRLF and BOM when write overwrites an existing UTF-8 file', async () => {
    const file = join(dir, 'win.txt')
    writeFileSync(file, Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('a\r\nb\r\n')]))

    const write = createPilotWriteTool(dir)
    await write.execute('call-1', { path: file, content: 'one\ntwo\n' })

    const written = readFileSync(file)
    expect(written.subarray(0, 3)).toEqual(Buffer.from([0xef, 0xbb, 0xbf]))
    expect(written.subarray(3).toString('utf-8')).toBe('one\r\ntwo\r\n')
  })

  it('blocks write from overwriting a non-UTF-8 file with garbled U+FFFD text, but allows clean UTF-8 rewrites with a note', async () => {
    const file = join(dir, 'gbk.txt')
    const raw = Buffer.from([0xd6, 0xd0, 0xce, 0xc4])
    writeFileSync(file, raw)

    const write = createPilotWriteTool(dir)

    await expect(
      write.execute('call-1', { path: file, content: 'broken \ufffd text\n' }),
    ).rejects.toThrow(/U\+FFFD/)
    expect(readFileSync(file)).toEqual(raw)

    const ok = await write.execute('call-2', { path: file, content: 'clean 中文\n' })
    expect(textOf(ok)).toContain('overwrote existing')
    expect(readFileSync(file, 'utf-8')).toBe('clean 中文\n')
  })

  it('writes new files as UTF-8 LF without BOM', async () => {
    const file = join(dir, 'nested', 'new.txt')

    const write = createPilotWriteTool(dir)
    await write.execute('call-1', { path: file, content: 'one\ntwo\n' })

    const written = readFileSync(file)
    expect(written.toString('utf-8')).toBe('one\ntwo\n')
    expect(written.subarray(0, 3)).not.toEqual(Buffer.from([0xef, 0xbb, 0xbf]))
  })

  it('states atomicity and encoding guarantees concisely in tool descriptions', () => {
    const edit = createPilotEditTool(dir)
    const write = createPilotWriteTool(dir)

    expect(edit.description).toContain('all-or-nothing')
    expect(edit.description).toContain('UTF-8')
    expect(edit.description).toContain('CRLF')
    expect(write.description).toContain('LF for new files')
    expect(write.description).toContain('BOM')
    expect(write.description).toContain('CRLF')
  })

  it('converts BMP files to PNG and omits corrupt PNG images on read', async () => {
    const bmpPath = join(dir, 'sample.bmp')
    const rowSize = 8
    const bmp = Buffer.alloc(54 + rowSize * 2)
    bmp.write('BM', 0, 'ascii')
    bmp.writeUInt32LE(bmp.length, 2)
    bmp.writeUInt32LE(54, 10)
    bmp.writeUInt32LE(40, 14)
    bmp.writeInt32LE(2, 18)
    bmp.writeInt32LE(2, 22)
    bmp.writeUInt16LE(1, 26)
    bmp.writeUInt16LE(24, 28)
    writeFileSync(bmpPath, bmp)

    const read = createPilotReadTool(dir)
    const bmpResult = await read.execute('call-bmp', { path: bmpPath })
    const imageBlock = bmpResult.content.find((block) => block.type === 'image')

    expect(imageBlock).toMatchObject({ type: 'image', mimeType: 'image/png' })
    expect(bmpResult.structuredContent).toMatchObject({ type: 'image', mimeType: 'image/png' })
    expect(textOf(bmpResult)).toContain('Converted from image/bmp to image/png.')

    const corruptPath = join(dir, 'broken.png')
    writeFileSync(
      corruptPath,
      Buffer.from([
        0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44,
        0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x02, 0x00, 0x00, 0x00,
      ]),
    )

    const corruptResult = await read.execute('call-corrupt', { path: corruptPath })
    expect(corruptResult.content.some((block) => block.type === 'image')).toBe(false)
    expect(textOf(corruptResult)).toContain('cannot be prepared for the model')
  })
})
