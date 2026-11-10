import type { AgentToolResult } from '@earendil-works/pi-agent-core'
import * as z from 'zod'
import { messageOf } from '../../../shared/core/guards.js'
import { searchWeb, type WebSearchResult } from '../search/index.js'
import { defineTool } from './define.js'
import { webFetchName } from './web-fetch.js'

const defaultLimit = 5
const maxLimit = 10

const resultOf = (text: string, isError = false): AgentToolResult<unknown> => ({
  content: [{ type: 'text', text }],
  details: {},
  ...(isError ? { isError: true } : {}),
})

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
  label: 'Search the web',
  description: [
    'Search the web and return titles, URLs and snippets.',
    'Search before answering a question that depends on current information, when the answer may have changed since your training data, or when you do not know which page to read.',
    'Results are summaries, not page content: read a promising result with web_fetch before relying on details or quoting specifics, and cite the URLs you used.',
  ].join(' '),
  group: 'web',
  core: false,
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
      return resultOf('Pass the keywords to search for.', true)
    }

    try {
      const result = await searchWeb({
        query,
        limit: params.limit ?? defaultLimit,
        signal,
      })

      if (!result.hits.length) {
        return resultOf(`No web results for "${query}" (provider: ${result.provider}).`)
      }

      return resultOf(formatOf(query, result))
    } catch (error) {
      return resultOf(`Web search failed: ${messageOf(error)}`, true)
    }
  },
})
