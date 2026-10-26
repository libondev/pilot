import type { DeferredTool, ToolModule } from './types.js'
import type { AgentTool } from '@earendil-works/pi-agent-core'
import { z } from 'zod'
import { defineTool } from './define.js'

/**
 * The one tool that exists only while lazy loading is on. It has two modes, and the split matters
 * for the prompt cache:
 *
 * - `query` (or no arguments) only *lists* tools that could be loaded. It changes no declaration,
 *   so it costs nothing but the round trip, and a model that is unsure can call it freely.
 * - `tools` loads the named ones, which is the only thing that changes the tool set. It happens
 *   once per name and never unloads, so a conversation pays at most one prompt rebuild per load.
 *
 * It is not in registry.ts because it has no meaning without a tool set to load from, and the user
 * cannot toggle it: it appears exactly when something is waiting to be loaded.
 */

export const loadToolsName = 'loadTools'

/** How many entries a query returns: enough to choose from, small enough to stay cheap. */
const listingLimit = 10

const loadToolsSchema = z.object({
  tools: z
    .array(z.string().min(1))
    .optional()
    .describe(
      'Names of tools to load. They can be called from the next step on, so ask only for what you need.',
    ),
  query: z
    .string()
    .optional()
    .describe(
      'Words to look for in the names and descriptions of tools that are not loaded yet. Without names, this lists them instead of loading anything.',
    ),
})

export type LoadResult = {
  /** Tools whose declaration has to reach the model before it can call them. */
  added: AgentTool<any>[]
  /** Names the model can already call; loading them again is a no-op, not a failure. */
  already: string[]
  /** Names that are not loadable: unknown, or turned off by the user. */
  unknown: string[]
}

/** Everything the tool needs to answer, kept behind callbacks so it stays live during a run. */
export type LoadToolsSource = {
  load: (names: string[]) => LoadResult
  /** Tools that can be loaded right now, each with the one line the prompt index shows. */
  catalog: () => readonly DeferredTool[]
  /** Every registered name, so a misspelling comes back as a correction. */
  known: () => readonly string[]
}

/** Levenshtein distance in two rows: the names are short and this only feeds a suggestion. */
const distance = (left: string, right: string) => {
  let previous = Array.from({ length: right.length + 1 }, (_, index) => index)

  for (let i = 1; i <= left.length; i += 1) {
    const current = [i]

    for (let j = 1; j <= right.length; j += 1) {
      current[j] = Math.min(
        previous[j] + 1,
        current[j - 1] + 1,
        previous[j - 1] + (left[i - 1] === right[j - 1] ? 0 : 1),
      )
    }

    previous = current
  }

  return previous[right.length]
}

/** How much of the start two names share; `ls` beats `edit` as a guess for `lsit` because of it. */
const sharedPrefix = (left: string, right: string) => {
  let index = 0

  while (index < left.length && index < right.length && left[index] === right[index]) {
    index += 1
  }

  return index
}

/**
 * Up to two names that differ only slightly from what the model asked for. A typo coming back as a
 * correction is what keeps it from retrying the same wrong name, and costs a few microseconds on a
 * handful of short strings.
 */
const suggestionsFor = (name: string, known: readonly string[]) => {
  const wanted = name.toLowerCase()
  const tolerated = Math.max(2, Math.floor(name.length / 3))

  return known
    .filter((candidate) => candidate !== name)
    .map((candidate) => ({
      candidate,
      score: distance(wanted, candidate.toLowerCase()),
      prefix: sharedPrefix(wanted, candidate.toLowerCase()),
    }))
    .filter(({ score }) => score <= tolerated)
    .sort(
      (left, right) =>
        left.score - right.score ||
        right.prefix - left.prefix ||
        left.candidate.length - right.candidate.length,
    )
    .slice(0, 2)
    .map(({ candidate }) => candidate)
}

const wordsOf = (value: string) =>
  value
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean)

/** How many of the query's words appear in the tool's name or description. */
const scoreOf = (tool: DeferredTool, words: readonly string[]) => {
  const text = `${tool.name} ${tool.description}`.toLowerCase()

  return words.filter((word) => text.includes(word)).length
}

const listing = (tools: readonly DeferredTool[]) =>
  tools.map((tool) => `- ${tool.name}: ${tool.description}`).join('\n')

export const createLoadToolsModule = (source: LoadToolsSource): ToolModule =>
  defineTool({
    name: loadToolsName,
    label: 'Load tools',
    group: 'chat',
    description: [
      'Tools that are not loaded yet are listed in the system prompt; list them here when you are not sure a tool exists, and load the ones you need by name.',
      'Without `tools` this only lists, so it never changes the conversation; with `tools` the named ones become callable from the next step on.',
    ].join(' '),
    schema: loadToolsSchema,
    execute: async (params) => {
      const names = params.tools ?? []

      if (names.length > 0) {
        // The same name twice would otherwise be reported twice
        const { added, already, unknown } = source.load([...new Set(names)])
        const loaded = added.map((tool) => tool.name)
        const missed = unknown.map((name) => {
          const closest = suggestionsFor(name, source.known())

          return closest.length
            ? `Not available: ${name}. Did you mean ${closest.join(' or ')}?`
            : `Not available: ${name}.`
        })
        const text = [
          loaded.length ? `Loaded: ${loaded.join(', ')}. You can call them from now on.` : '',
          already.length ? `Already available: ${already.join(', ')}.` : '',
          ...missed,
        ]
          .filter(Boolean)
          .join(' ')

        return {
          content: [{ type: 'text', text }],
          details: { loaded, already, unknown },
          isError: loaded.length === 0 && already.length === 0,
        }
      }

      const catalog = source.catalog()

      if (!catalog.length) {
        return {
          content: [{ type: 'text', text: 'Every tool is already available.' }],
          details: { listed: [] },
        }
      }

      const query = params.query?.trim() ?? ''
      const words = wordsOf(query)
      const ranked = words.length
        ? catalog
            .map((tool) => ({ tool, score: scoreOf(tool, words) }))
            .filter(({ score }) => score > 0)
            .sort((left, right) => right.score - left.score)
            .map(({ tool }) => tool)
        : catalog
      // A query that matches nothing still shows the catalog, so a bad guess is not a dead end
      const candidates = ranked.length ? ranked : catalog
      const shown = candidates.slice(0, listingLimit)
      const heading = !words.length
        ? `Tools that can be loaded (${catalog.length})`
        : ranked.length
          ? `Tools matching "${query}" (${ranked.length})`
          : `No tool matches "${query}". Tools that can be loaded (${catalog.length})`
      const rest = candidates.length - shown.length

      return {
        content: [
          {
            type: 'text',
            text: [
              `${heading}:`,
              listing(shown),
              rest > 0 ? `…and ${rest} more.` : '',
              `Call ${loadToolsName} with the names you need.`,
            ]
              .filter(Boolean)
              .join('\n'),
          },
        ],
        details: { listed: shown.map((tool) => tool.name) },
      }
    },
  })
