import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, expect, it } from 'vite-plus/test'
import { readWorkspaceRoots } from './workspace-file.js'

const home = mkdtempSync(join(tmpdir(), 'pilot-workspace-file-'))

afterAll(() => {
  rmSync(home, { recursive: true, force: true })
})

it('reads a .code-workspace written with comments and trailing commas', () => {
  const file = join(home, 'pm.code-workspace')
  writeFileSync(
    file,
    `{
	// folders of the project
	"folders": [
		{ "path": "one" },
		{ "path": "two" },
	],
	"settings": {},
}`,
  )

  expect(readWorkspaceRoots(file)?.map((root) => root.path)).toEqual([
    join(home, 'one'),
    join(home, 'two'),
  ])
})

it('tells an invalid file apart from one that lists no folders', () => {
  const broken = join(home, 'broken.code-workspace')
  const empty = join(home, 'empty.code-workspace')
  writeFileSync(broken, '{ "folders": [ }')
  writeFileSync(empty, '{ "folders": [] }')

  expect(readWorkspaceRoots(broken)).toBeNull()
  expect(readWorkspaceRoots(empty)).toEqual([])
  expect(readWorkspaceRoots(join(home, 'missing.code-workspace'))).toBeNull()
})
