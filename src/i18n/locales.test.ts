import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vite-plus/test'

const dir = 'src/locales'
const catalogFiles = readdirSync(dir)
  .filter((name) => name.endsWith('.json'))
  .sort()

const keysOf = (value: Record<string, unknown>, prefix = ''): Set<string> => {
  const keys = new Set<string>()

  for (const [key, entry] of Object.entries(value)) {
    const name = prefix ? `${prefix}.${key}` : key

    if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
      for (const nested of keysOf(entry as Record<string, unknown>, name)) {
        keys.add(nested)
      }
    } else {
      keys.add(name)
    }
  }

  return keys
}

const keysIn = (file: string) =>
  keysOf(JSON.parse(readFileSync(join(dir, file), 'utf8')) as Record<string, unknown>)

describe('locale catalogs', () => {
  it('keeps every catalog aligned with en.json', () => {
    expect(catalogFiles).toContain('en.json')

    const source = keysIn('en.json')

    for (const file of catalogFiles) {
      if (file === 'en.json') {
        continue
      }

      const keys = keysIn(file)

      expect({
        file,
        missing: [...source].filter((key) => !keys.has(key)).sort(),
        extra: [...keys].filter((key) => !source.has(key)).sort(),
      }).toEqual({ file, missing: [], extra: [] })
    }
  })
})
