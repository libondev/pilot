import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vite-plus/test'

/**
 * The settings page falls back to a module's English label when a locale has no copy, which leaves a
 * translated UI half English. This reads the tool modules instead of importing them: the registry
 * pulls in Electron, and a tool that is never built here still needs its copy.
 */

const toolDirs = ['electron/main/tools', 'shared/tools']
const locales = ['src/locales/en.json', 'src/locales/zh-CN.json']

const sourcesOf = (dir: string) =>
  readdirSync(dir)
    .filter((name) => name.endsWith('.ts') && !name.endsWith('.test.ts'))
    .map((name) => [join(dir, name), readFileSync(join(dir, name), 'utf8')] as const)

const namedSources = sourcesOf(toolDirs[0])
const allSources = [...namedSources, ...sourcesOf(toolDirs[1])]

const namesOf = (): Set<string> => {
  // A tool spells its name either as a literal or through a constant, sometimes imported
  const constants = new Map(
    allSources.flatMap(([, source]) =>
      [...source.matchAll(/const\s+([A-Za-z_$][\w$]*)\s*=\s*'([^']+)'/g)].map((match) => [
        match[1],
        match[2],
      ]),
    ),
  )
  const names = new Set<string>()

  for (const [, source] of namedSources) {
    for (const match of source.matchAll(/name:\s*(?:'([^']+)'|([A-Za-z_$][\w$]*))/g)) {
      const name = match[1] ?? constants.get(match[2])

      if (name !== undefined && /^[a-z0-9_]+$/.test(name)) {
        names.add(name)
      }
    }
  }

  return names
}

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

describe('tool copy', () => {
  it('has a label and a description for every built-in tool in every locale', () => {
    const names = namesOf()

    // A scan that stopped finding the modules would make the assertion below vacuous
    expect([...names]).toEqual(
      expect.arrayContaining([
        'codemode',
        'delegate',
        'subagent',
        'shared_note',
        'shared_board',
        'advisor',
        'web_browser',
      ]),
    )
    expect(names.size).toBeGreaterThan(15)

    for (const locale of locales) {
      const { tools } = JSON.parse(readFileSync(locale, 'utf8')) as {
        tools: Record<string, unknown>
      }
      const keys = keysOf(tools)
      const missing = [...names].flatMap((name) =>
        [`${name}.label`, `${name}.description`].filter((key) => !keys.has(key)),
      )

      expect({ locale, missing }).toEqual({ locale, missing: [] })
    }
  })
})
