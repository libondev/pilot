/// <reference types="node" />
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vite-plus/test'

const root = fileURLToPath(new URL('../..', import.meta.url))
const sourceRoot = join(root, 'src')

const walk = (dir: string): string[] =>
  readdirSync(dir).flatMap((name: string) => {
    const path = join(dir, name)

    return statSync(path).isDirectory() ? walk(path) : [path]
  })

const flatten = (value: unknown, prefix = ''): string[] =>
  Object.entries(value as Record<string, unknown>).flatMap(([key, child]) =>
    child !== null && typeof child === 'object'
      ? flatten(child, `${prefix}${key}.`)
      : [`${prefix}${key}`],
  )

const readCatalog = (name: string) =>
  flatten(JSON.parse(readFileSync(join(sourceRoot, 'locales', name), 'utf8')))

const enKeys = new Set(readCatalog('en.json'))
const zhKeys = new Set(readCatalog('zh-CN.json'))

const sources = walk(sourceRoot).filter(
  (path) =>
    /\.(vue|ts)$/.test(path) &&
    !path.endsWith('.d.ts') &&
    !path.endsWith('.test.ts') &&
    !path.endsWith('.spec.ts') &&
    !path.includes(join('src', 'locales')),
)

const keysUsedIn = (path: string) => {
  const text = readFileSync(path, 'utf8')
  const keys: string[] = []

  for (const match of text.matchAll(/\$?\bt\(\s*['"]([^'"]+)['"]/g)) {
    keys.push(match[1])
  }

  // Keys held in constants, such as the protocol label map in the provider section.
  for (const match of text.matchAll(/['"]((?:settings|header|home|sidebar|app)\.[\w.]+)['"]/g)) {
    keys.push(match[1])
  }

  return keys
}

describe('message catalogs', () => {
  it('has the same keys in every language', () => {
    expect([...enKeys].filter((key) => !zhKeys.has(key))).toEqual([])
    expect([...zhKeys].filter((key) => !enKeys.has(key))).toEqual([])
  })

  it('resolves every literal key used in the renderer', () => {
    const missing: string[] = []

    for (const path of sources) {
      for (const key of keysUsedIn(path)) {
        if (!enKeys.has(key) || !zhKeys.has(key)) {
          missing.push(`${key} (${relative(root, path)})`)
        }
      }
    }

    expect(missing).toEqual([])
  })
})
