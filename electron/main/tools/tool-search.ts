import type { ToolModule } from './types.js'
import type { AgentTool, AgentToolResult } from '@earendil-works/pi-agent-core'
import type { Tool } from '@earendil-works/pi-ai'
import { createToolSearchExtension } from '@earendil-works/pi-coding-agent'

/**
 * pi's `tool_search`, adapted to our registry: the extension factory gets a stub that speaks our load
 * path, so a search ranks pending tools with pi's BM25 and the matches are declared on the next
 * request through the same `onLoaded` callback any other load uses. A query both finds and loads.
 */

export const toolSearchName = 'tool_search'

/** What the ranker sees: the full description and schema, not the prompt-index summary. */
export type SearchableTool = {
  name: string
  description: string
  parameters: unknown
}

/** Everything the stub needs to search and load, kept behind callbacks so it stays live mid-run. */
type ToolSearchSource = {
  load: (names: readonly string[]) => unknown
  searchable: () => readonly SearchableTool[]
  active: () => readonly string[]
}

type ToolSearchDefinition = {
  name: string
  label: string
  description: string
  parameters: Tool['parameters']
  execute: (
    toolCallId: string,
    params: { query: string; limit?: number },
  ) => Promise<AgentToolResult<unknown>>
}

export const createToolSearchModule = (source: ToolSearchSource): ToolModule => {
  let definition: ToolSearchDefinition | undefined

  // The factory only touches `registerTool` and the three tool-set methods, so a partial stub is
  // enough; pi reads `exposure` off the entries to decide what is searchable
  void createToolSearchExtension()({
    registerTool: (tool: ToolSearchDefinition) => {
      definition = tool
    },
    getAllTools: () => source.searchable().map((tool) => ({ ...tool, exposure: 'deferred' })),
    getActiveTools: () => [...source.active()],
    setActiveTools: (names: readonly string[]) => {
      const active = new Set(source.active())
      const fresh = names.filter((name) => !active.has(name))

      if (fresh.length) {
        source.load(fresh)
      }
    },
  } as unknown as Parameters<ReturnType<typeof createToolSearchExtension>>[0])

  if (!definition) {
    throw new Error('the tool_search extension did not register its tool')
  }

  const registered = definition

  return {
    name: registered.name,
    group: 'chat',
    replay: 'safe',
    concurrencySafe: true,
    create: (): AgentTool<any> =>
      ({
        name: registered.name,
        label: registered.label,
        description: registered.description,
        parameters: registered.parameters,
        concurrencySafe: true,
        execute: (toolCallId, params) =>
          registered.execute(toolCallId, params as { query: string; limit?: number }),
      }) as AgentTool<any>,
  }
}
