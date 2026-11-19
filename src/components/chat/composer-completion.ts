import type { ListOption, ListOptionEntry, ListOptionGroup, ListOptions } from 'pxd'
import { fuzzyMatch } from '../../../shared/chat/fuzzy.js'

const isGroup = (entry: ListOptionEntry): entry is ListOptionGroup =>
  (entry as { type?: unknown }).type === 'group'

const scoreOf = (option: ListOption, needle: string) => {
  const match = fuzzyMatch(String(option.label ?? ''), needle)

  if (match) {
    return match.score
  }

  // A command can also be found by what it does, which only beats no match at all
  return option.description?.toLowerCase().includes(needle) ? 1 : 0
}

/** Keeps the groups but drops what no longer matches, each group ranked by its best rows. */
export const filterCommandGroups = (groups: ListOptions, query: string): ListOptions => {
  const needle = query.trim().toLowerCase()

  if (!needle) {
    return groups
  }

  return groups.flatMap<ListOptionEntry>((entry) => {
    if (!isGroup(entry)) {
      return scoreOf(entry, needle) > 0 ? [entry] : []
    }

    const options = entry.options
      .map((option) => ({ option, score: scoreOf(option, needle) }))
      .filter((scored) => scored.score > 0)
      .sort((left, right) => right.score - left.score)
      .map((scored) => scored.option)

    return options.length ? [{ ...entry, options }] : []
  })
}
