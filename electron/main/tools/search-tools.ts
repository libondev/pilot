import type { DeferredTool, ToolModule } from './types.js'
import type { AgentTool } from '@earendil-works/pi-agent-core'
import { z } from 'zod'
import { defineTool } from './define.js'

/**
 * The one tool that exists only while lazy loading is on. It has two jobs, and the split matters for
 * the prompt cache:
 *
 * - `query`, or no arguments at all, only *finds* tools that are not loaded. It changes no
 *   declaration, so it costs nothing but a round trip, and a model that is unsure can call it freely.
 * - `tools` loads the named ones, which is the only thing that changes the tool set. It happens
 *   once per name and never unloads, so a conversation pays at most one prompt rebuild per load.
 *
 * It is not in registry.ts because it has no meaning without a tool set to load from, and the user
 * cannot toggle it: it appears exactly when something is waiting to be loaded.
 */

export const searchToolsName = 'searchTools'

/** How many entries a search returns: enough to choose from, small enough to stay cheap. */
const listingLimit = 10

const searchToolsSchema = z.object({
  query: z
    .string()
    .optional()
    .describe(
      'Words to look for in the names and descriptions of tools that are not loaded yet. Use it when you are not sure what a tool is called.',
    ),
  tools: z
    .array(z.string().min(1))
    .optional()
    .describe(
      'Names of tools to load. They can be called from the next step on, so ask only for what you need.',
    ),
})

type SearchResult = {
  added: AgentTool<any>[]
  already: string[]
  unknown: string[]
}

/** Everything the tool needs to answer, kept behind callbacks so it stays live during a run. */
type SearchToolsSource = {
  load: (names: string[]) => SearchResult
  catalog: () => readonly DeferredTool[]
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

/**
 * The catalog, narrowed by a query. Ties keep the catalog order because a stable sort is what makes
 * the same query return the same list.
 */
const found = (query: string, catalog: readonly DeferredTool[]) => {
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
    text: [`${heading}:`, listing(shown), rest > 0 ? `…and ${rest} more.` : '']
      .filter(Boolean)
      .join('\n'),
    names: shown.map((tool) => tool.name),
  }
}

export const createSearchToolsModule = (source: SearchToolsSource): ToolModule =>
  defineTool({
    name: searchToolsName,
    label: 'Search tools',
    group: 'chat',
    description: [
      'Find the tools that are not loaded yet, and load the ones you need by exact name.',
      '`query` matches names and descriptions without changing anything; `tools` makes the named ones callable from the next step on.',
      'With neither argument it shows the whole catalog.',
    ].join(' '),
    schema: searchToolsSchema,
    execute: async (params) => {
      // The same name twice would otherwise be reported twice
      const names = [...new Set(params.tools ?? [])]
      const query = params.query?.trim() ?? ''
      const loaded: string[] = []
      const already: string[] = []
      const missed: string[] = []

      if (names.length > 0) {
        const result = source.load(names)

        loaded.push(...result.added.map((tool) => tool.name))
        already.push(...result.already)

        for (const name of result.unknown) {
          const closest = suggestionsFor(name, source.known())

          missed.push(
            closest.length
              ? `Not available: ${name}. Did you mean ${closest.join(' or ')}?`
              : `Not available: ${name}.`,
          )
        }
      }

      // Only the query, or nothing at all, asks for the catalog; loading already narrowed it
      const section = query || !names.length ? found(query, source.catalog()) : undefined
      const text = [
        loaded.length ? `Loaded: ${loaded.join(', ')}. You can call them from now on.` : '',
        already.length ? `Already available: ${already.join(', ')}.` : '',
        ...missed,
        section?.text ?? '',
        section ? `Load one with \`tools\`, or search again with other words.` : '',
      ]
        .filter(Boolean)
        .join('\n\n')

      return {
        content: [{ type: 'text', text }],
        details: {
          loaded,
          already,
          unknown: names.filter((name) => !loaded.includes(name) && !already.includes(name)),
          listed: section?.names ?? [],
        },
        // Only a load that matched nothing is a failed call; a search always has something to show
        isError: names.length > 0 && loaded.length === 0 && already.length === 0,
      }
    },
  })
