import { dataPath, readJson, writeTextAtomically } from '../../shared/storage/json-file.js'

/**
 * How often a file was mentioned and how recently, which is what lifts the ones someone keeps
 * reaching for above the ones that merely match. Keyed by absolute path, so a file counts once
 * however many workspaces reach it, and the ordering never has to know about workspaces.
 */

const MAX_ENTRIES = 2000
const MAX_AGE = 90 * 24 * 60 * 60 * 1000
const SAVE_DELAY = 1000

type Usage = { count: number; at: number }
type UsageFile = Record<string, Usage>

let cache: UsageFile | undefined
let timer: ReturnType<typeof setTimeout> | undefined

const file = () => dataPath('mentions.json')

const load = (): UsageFile => {
  if (cache) {
    return cache
  }

  try {
    const stored = readJson<UsageFile>(file())

    cache = stored && typeof stored === 'object' ? stored : {}
  } catch {
    // A broken file costs the ordering only, never a mention
    cache = {}
  }

  return cache
}

const prune = (usage: UsageFile): UsageFile => {
  const cutoff = Date.now() - MAX_AGE
  const entries = Object.entries(usage)
    .filter(([, entry]) => typeof entry?.at === 'number' && entry.at >= cutoff)
    .sort((left, right) => right[1].at - left[1].at)
    .slice(0, MAX_ENTRIES)

  return Object.fromEntries(entries)
}

const save = () => {
  timer = undefined

  const usage = prune(load())

  cache = usage

  try {
    writeTextAtomically(file(), `${JSON.stringify(usage, null, 2)}\n`)
  } catch {
    // The next mention retries; a lost ordering entry is not worth interrupting the user for
  }
}

/** 0 for a file nobody mentions; higher for one that is used often and recently. */
export const usageBoost = (key: string): number => {
  const entry = load()[key]

  if (!entry) {
    return 0
  }

  const age = Date.now() - entry.at
  const recency = age < 3_600_000 ? 8 : age < 86_400_000 ? 5 : age < 604_800_000 ? 2 : 0

  return Math.min(entry.count, 10) * 1.5 + recency
}

export const recordUsage = (key: string) => {
  const usage = load()
  const entry = usage[key]

  usage[key] = { count: (entry?.count ?? 0) + 1, at: Date.now() }

  timer ??= setTimeout(save, SAVE_DELAY)
}
