import { existsSync, readdirSync } from 'node:fs'
import { basename, join } from 'node:path'

/**
 * The `.md` files directly inside a folder. Agents, commands and frontmatter hooks all discover
 * markdown the same way; a folder that is missing or unreadable contributes nothing rather than
 * failing the whole list.
 */
export const markdownFilesIn = (dir: string): string[] => {
  if (!existsSync(dir)) {
    return []
  }

  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith('.md'))
      .map((entry) => join(dir, entry.name))
  } catch {
    return []
  }
}

/** The name a markdown file is known by when its frontmatter declares none. */
export const markdownStem = (path: string) => basename(path).replace(/\.md$/i, '')
