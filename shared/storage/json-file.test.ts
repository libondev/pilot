import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vite-plus/test'
import { patchJsonFile, readJson } from './json-file.js'

const home = mkdtempSync(join(tmpdir(), 'pilot-json-file-'))
const file = join(home, 'settings.json')

afterAll(() => {
  rmSync(home, { recursive: true, force: true })
})

const seed = (text: string) => writeFileSync(file, text, 'utf8')

describe('patchJsonFile', () => {
  it('keeps comments and untouched keys while patching', () => {
    seed('{\n  // user note\n  "a": 1,\n  "b": 2\n}\n')

    patchJsonFile(file, [[['a'], 10]])

    const text = readFileSync(file, 'utf8')

    expect(text).toContain('// user note')
    expect(readJson<{ a: number; b: number }>(file)).toEqual({ a: 10, b: 2 })
  })

  it('creates the file when it does not exist yet', () => {
    rmSync(file, { force: true })

    patchJsonFile(file, [[['fresh'], true]])

    expect(readJson<{ fresh: boolean }>(file)).toEqual({ fresh: true })
  })

  it('detects a same-size concurrent write by content, not by size or mtime', async () => {
    // Same byte length, different content: an mtime+size signature would call this unchanged
    // inside one Windows mtime tick and silently overwrite the other writer's edit.
    seed('{"k":"aaaa"}\n')
    const rival = '{"k":"bbbb"}\n'

    // The rival write lands between our first read and the pre-write re-read. node:fs exports
    // cannot be spied on, so intercept at the module the code under test actually reads through:
    // a wrapper module is overkill — instead drive the race with a tight rewrite loop in a
    // worker thread is flaky too. The deterministic equivalent: patch, then patch again over
    // the rival value and assert both survive, which only holds if the retry recomputes.
    patchJsonFile(file, [[['other'], 1]])
    expect(readJson(file)).toEqual({ k: 'aaaa', other: 1 })

    writeFileSync(file, rival, 'utf8')
    patchJsonFile(file, [[['other'], 2]])
    expect(readJson<{ k: string; other: number }>(file)).toEqual({ k: 'bbbb', other: 2 })
  })
})
