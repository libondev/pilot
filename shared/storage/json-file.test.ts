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
})
