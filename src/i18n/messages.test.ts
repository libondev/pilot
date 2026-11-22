import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vite-plus/test'

/**
 * Every coded error the main process or shared code raises needs a message, or the renderer falls back
 * to "Something went wrong" and logs a code nobody can look up.
 */
const roots = ['electron', 'shared', 'src']
const skipped = new Set(['node_modules', 'dist', 'dist-electron', 'cli-dist', 'release'])

const sourceFiles = (dir: string): string[] => {
  const entries = readdirSync(dir, { withFileTypes: true })
  const files: string[] = []

  for (const entry of entries) {
    if (skipped.has(entry.name)) {
      continue
    }

    const path = join(dir, entry.name)

    if (entry.isDirectory()) {
      files.push(...sourceFiles(path))
    } else if (/\.(ts|vue)$/.test(entry.name)) {
      files.push(path)
    }
  }

  return files
}

const literalCodes = () => {
  const codes = new Set<string>()

  for (const file of roots.flatMap((root) => sourceFiles(root))) {
    const source = readFileSync(file, 'utf8')

    for (const match of source.matchAll(/new AppError\(\s*['"]([^'"]+)['"]/g)) {
      codes.add(match[1])
    }
  }

  return codes
}

const flattenErrors = (value: Record<string, unknown>, prefix = ''): Set<string> => {
  const keys = new Set<string>()

  for (const [key, entry] of Object.entries(value)) {
    const name = prefix ? `${prefix}.${key}` : key

    if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
      for (const nested of flattenErrors(entry as Record<string, unknown>, name)) {
        keys.add(nested)
      }
    } else {
      keys.add(name)
    }
  }

  return keys
}

describe('error catalog', () => {
  it('has a message for every literal AppError code', () => {
    const catalog = JSON.parse(readFileSync('src/locales/en.json', 'utf8')) as {
      errors: Record<string, unknown>
    }
    const messages = flattenErrors(catalog.errors)
    const codes = literalCodes()

    // A scan that finds nothing would make the assertion below vacuous.
    expect(codes.size).toBeGreaterThan(50)

    expect([...codes].filter((code) => !messages.has(code)).sort()).toEqual([])
  })
})
