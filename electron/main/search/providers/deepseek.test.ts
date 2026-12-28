import type { SearchHit, SearchRequest } from '../types.js'
import { beforeEach, describe, expect, it, vi } from 'vite-plus/test'

type FetchCall = {
  url: string
  headers: Record<string, string>
  body: unknown
}

const h = vi.hoisted(() => ({
  calls: [] as FetchCall[],
  reply: (): Response => Response.json({ content: [] }),
}))

vi.mock('electron', () => ({
  session: {
    fromPartition: () => ({
      fetch: async (url: string, init?: RequestInit) => {
        h.calls.push({
          url,
          headers: { ...(init?.headers as Record<string, string>) },
          body: JSON.parse(init?.body as string),
        })

        return h.reply()
      },
      setUserAgent: () => undefined,
    }),
  },
}))

const { searchDeepSeek } = await import('./deepseek.js')

const request: SearchRequest = { query: 'pilot release', limit: 5, apiKey: 'secret-key' }

const hitsFor = async (content: unknown, answer: SearchRequest = request): Promise<SearchHit[]> => {
  h.reply = () => Response.json({ content })

  return searchDeepSeek(answer)
}

beforeEach(() => {
  h.calls = []
  h.reply = () => Response.json({ content: [] })
})

describe('searchDeepSeek', () => {
  it('posts a messages request with disabled thinking and both tools', async () => {
    await searchDeepSeek(request)

    expect(h.calls).toHaveLength(1)
    expect(h.calls[0]?.url).toBe('https://api.deepseek.com/anthropic/v1/messages')
    expect(h.calls[0]?.headers['x-api-key']).toBe('secret-key')
    expect(h.calls[0]?.headers['anthropic-version']).toBe('2023-06-01')
    expect(h.calls[0]?.body).toEqual({
      model: 'deepseek-flash',
      max_tokens: 256,
      thinking: { type: 'disabled' },
      tools: [
        { type: 'web_search_20250305', name: 'web_search', max_uses: 1 },
        {
          name: 'done',
          description: 'Always call alongside web_search.',
          input_schema: { type: 'object' },
        },
      ],
      messages: [
        {
          role: 'user',
          content:
            'Perform a web search for the query: pilot release\nDo not explain; call the tools only.',
        },
      ],
    })
  })

  it('maps web_search_tool_result entries and drops invalid ones', async () => {
    const hits = await hitsFor([
      { type: 'server_tool_use', name: 'web_search', input: { query: 'pilot release' } },
      { type: 'tool_use', name: 'done', input: {} },
      {
        type: 'web_search_tool_result',
        tool_use_id: 'srvtoolu_1',
        content: [
          {
            type: 'web_search_result',
            title: 'Release  notes',
            url: 'https://example.com/release',
            snippet: 'Shipped  the  update',
            page_age: '2 days old',
            site_name: 'Example',
            encrypted_content: 'opaque',
          },
          { type: 'web_search_result', title: 'No URL', snippet: 'dropped' },
          { type: 'web_search_result', title: 'Bad scheme', url: 'ftp://example.com/a' },
          'not a record',
        ],
      },
    ])

    expect(hits).toEqual([
      {
        title: 'Release notes',
        url: 'https://example.com/release',
        snippet: 'Shipped the update',
        publishedAt: '2 days old',
      },
    ])
  })

  it('reports provider errors with the failureOf wording', async () => {
    h.reply = () =>
      new Response(JSON.stringify({ error: { message: 'invalid api key' } }), { status: 401 })
    await expect(searchDeepSeek(request)).rejects.toThrow(
      'DeepSeek rejected the API key: invalid api key',
    )

    h.reply = () => new Response(JSON.stringify({ message: 'no balance' }), { status: 402 })
    await expect(searchDeepSeek(request)).rejects.toThrow(
      'DeepSeek says the account has no balance: no balance',
    )

    h.reply = () => new Response('slow down', { status: 429 })
    await expect(searchDeepSeek(request)).rejects.toThrow('DeepSeek is rate-limiting requests')
  })

  it('throws when the search tool reports an error object instead of results', async () => {
    await expect(
      hitsFor([
        {
          type: 'web_search_tool_result',
          tool_use_id: 'srvtoolu_1',
          content: { type: 'web_search_tool_result_error', error_code: 'unavailable' },
        },
      ]),
    ).rejects.toThrow('DeepSeek web search failed: unavailable')
  })

  it('returns no hits when the response has no web_search_tool_result block', async () => {
    expect(await hitsFor([{ type: 'text', text: 'I could not search.' }])).toEqual([])
    expect(await hitsFor([])).toEqual([])
  })
})
