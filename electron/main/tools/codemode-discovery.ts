import type { CodemodeTool } from '@earendil-works/pi-codemode'

type Runtime = typeof import('@earendil-works/pi-codemode')

export const createDiscovery = (tools: CodemodeTool[], runtime: Runtime) => {
  const byName = new Map(tools.map((tool) => [tool.name, tool]))
  for (const tool of tools) {
    const alias = runtime.toCodemodeIdentifier(tool.name)
    if (!byName.has(alias)) {
      byName.set(alias, tool)
    }
  }

  const summary = ({ name, description }: CodemodeTool) => ({
    name,
    description: (description ?? '').split(/(?<=\.)\s|\n/, 1)[0].slice(0, 120),
  })
  const signature = (tool: CodemodeTool) => {
    const options = { inputMaxChars: 320 }
    const rendered = runtime.renderToolSignature(tool, options)
    if (rendered.length <= 512) {
      return rendered
    }
    return runtime.renderToolSignature({ name: tool.name, inputSchema: tool.inputSchema }, options)
  }
  const describe = (name: unknown) => {
    const tool = typeof name === 'string' ? byName.get(name) : undefined
    if (!tool) {
      return { name, error: 'Unknown tool. Use searchTools(query) to find a callable name.' }
    }
    return {
      name: tool.name,
      description: tool.description,
      signature: runtime.renderToolSignature(tool),
      parameters: tool.inputSchema,
      outputSchema: tool.outputSchema,
    }
  }

  const search = (query: unknown) => {
    const needle = typeof query === 'string' ? query.trim().toLowerCase() : ''
    if (!needle) {
      return []
    }
    const terms = needle.split(/\s+/)
    const rank = (tool: CodemodeTool) => {
      const name = tool.name.toLowerCase()
      const alias = runtime.toCodemodeIdentifier(tool.name).toLowerCase()
      if (name === needle || alias === needle) {
        return 0
      }
      if (name.startsWith(needle) || alias.startsWith(needle)) {
        return 1
      }
      if (terms.every((term) => name.includes(term) || alias.includes(term))) {
        return 2
      }
      const text = `${name} ${alias} ${tool.description ?? ''}`.toLowerCase()
      return terms.every((term) => text.includes(term)) ? 3 : -1
    }
    return tools
      .map((tool) => ({ tool, rank: rank(tool) }))
      .filter((hit) => hit.rank >= 0)
      .sort((a, b) => a.rank - b.rank || a.tool.name.localeCompare(b.tool.name))
      .slice(0, 5)
      .map(({ tool }) => ({ ...summary(tool), signature: signature(tool) }))
  }

  const globals: CodemodeTool[] = [
    { name: 'listTools', execute: () => tools.map(summary) },
    { name: 'searchTools', execute: search },
    {
      name: 'describeTool',
      execute: (value) => (Array.isArray(value) ? value.map(describe) : describe(value)),
    },
  ]

  // QuickJS's proxy already picks close names. Only resolve suggestions from this script's catalog.
  const hint = (message: string) => {
    const match = /^tools\..+? does not exist\. Did you mean tools\.([\w$]+)/.exec(message)
    const tool = match && byName.get(match[1])
    return tool ? `\nSignature: ${signature(tool)}` : ''
  }
  return { globals, hint }
}
