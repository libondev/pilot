import * as z from 'zod'
import { messageOf } from '../../../shared/core/guards.js'
import { searchWeb, type WebSearchResult } from '../search/index.js'
import { defineTool, textResult } from './define.js'
import { webFetchName } from './web-fetch.js'

const defaultLimit = 5
const maxLimit = 10

const formatOf = (query: string, result: WebSearchResult) => {
  const lines = [`Web search results (provider: ${result.provider}) for "${query}":`, '']

  result.hits.forEach((hit, index) => {
    lines.push(`${index + 1}. ${hit.title}`)
    lines.push(`   ${hit.url}`)

    if (hit.snippet) {
      lines.push(`   ${hit.snippet}`)
    }

    if (hit.publishedAt) {
      lines.push(`   Published: ${hit.publishedAt}`)
    }

    lines.push('')
  })

  return lines.join('\n').trim()
}

export const webSearchModule = defineTool({
  name: 'web_search',
  replay: 'safe',
  concurrencySafe: true,
  label: 'Search the web',
  description: [
    'Search the web and return titles, URLs and snippets.',
    'Search before answering a question that depends on current information, when the answer may have changed since your training data, or when you do not know which page to read.',
    'Results are summaries, not page content: read a promising result with web_fetch before relying on details or quoting specifics, and cite the URLs you used.',
  ].join(' '),
  group: 'web',
  // A result is a summary; the page it names is the next call, and one search should bring both
  loadsWith: [webFetchName],
  schema: z.object({
    query: z.string().min(1).max(200).describe('Search keywords, not a full question.'),
    limit: z
      .number()
      .int()
      .min(1)
      .max(maxLimit)
      .optional()
      .describe(`Number of results (default: ${defaultLimit}, max: ${maxLimit}).`),
  }),
  execute: async (params, _host, { signal }) => {
    const query = params.query.trim()

    if (!query) {
      return textResult('Pass the keywords to search for.', true)
    }

    try {
      const result = await searchWeb({
        query,
        limit: params.limit ?? defaultLimit,
        signal,
      })

      if (!result.hits.length) {
        return textResult(`No web results for "${query}" (provider: ${result.provider}).`)
      }

      return textResult(formatOf(query, result))
    } catch (error) {
      return textResult(`Web search failed: ${messageOf(error)}`, true)
    }
  },
})
