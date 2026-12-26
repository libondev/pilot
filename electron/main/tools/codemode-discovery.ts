import type { ToolDeclaration } from './types.js'
import type { CodemodeJsonSchema, CodemodeTool } from '@earendil-works/pi-codemode'
import {
  codemodeSection,
  discover,
  offeredToolsLine,
  type DiscoveryCatalog,
  type DiscoveryNamespace,
  type DiscoveryTool,
} from '@earendil-works/pi-codemode/discovery'

type Runtime = typeof import('@earendil-works/pi-codemode')

export const DEFAULT_CODEMODE_INLINE_BUDGET = 1200

const textOutput = { type: 'string' }
const textOrImages = {
  anyOf: [
    textOutput,
    {
      type: 'object',
      required: ['text', 'images'],
      properties: {
        text: textOutput,
        images: {
          type: 'array',
          items: {
            type: 'object',
            required: ['type', 'data', 'mimeType'],
            properties: { type: { const: 'image' }, data: textOutput, mimeType: textOutput },
          },
        },
      },
    },
  ],
}
const textTools = new Set(['edit', 'write', 'find', 'grep', 'ls'])

export const codemodeTypesOf = (declaration: ToolDeclaration) => {
  const inputSchema = declaration.parameters as Record<string, unknown> | undefined
  const outputSchema = declaration.outputSchema as Record<string, unknown> | undefined

  return {
    inputSchema,
    outputSchema: outputSchema ?? (textTools.has(declaration.name) ? textOutput : textOrImages),
  }
}

const namespaceOfToolName = (name: string): string | undefined => {
  const match = /^mcp__([^_]+(?:_[^_]+)*)__/.exec(name)

  return match?.[1]
}

const toDiscoveryTool = (tool: {
  name: string
  description?: string
  inputSchema?: CodemodeJsonSchema
  outputSchema?: CodemodeJsonSchema
}): DiscoveryTool => {
  const namespace = namespaceOfToolName(tool.name)

  return {
    name: tool.name,
    description: tool.description ?? '',
    inputSchema: tool.inputSchema ?? { type: 'object', properties: {} },
    outputSchema: tool.outputSchema ?? textOutput,
    ...(namespace ? { namespace } : {}),
  }
}

export const buildDiscoveryCatalog = (
  tools: readonly CodemodeTool[],
  pendingNamespaces: readonly string[] = [],
): DiscoveryCatalog => {
  const discoveryTools = tools.map(toDiscoveryTool)
  const namespacesByName = new Map<string, DiscoveryNamespace>()

  for (const tool of discoveryTools) {
    if (tool.namespace && !namespacesByName.has(tool.namespace)) {
      namespacesByName.set(tool.namespace, { name: tool.namespace })
    }
  }

  for (const pending of pendingNamespaces) {
    if (!namespacesByName.has(pending)) {
      namespacesByName.set(pending, {
        name: pending,
        description: 'Connecting MCP server; direct calls wait up to 60s for it to become ready.',
        pending: true,
      })
    }
  }

  return {
    tools: discoveryTools,
    namespaces: [...namespacesByName.values()],
  }
}

export const renderCodemodePromptHint = (input: {
  offered: readonly ToolDeclaration[]
  scriptOnly: readonly ToolDeclaration[]
  deferred: readonly ToolDeclaration[]
  pendingNamespaces?: readonly string[]
  inlineBudget?: number
}): string => {
  const toEntry = (declaration: ToolDeclaration): DiscoveryTool => {
    const { inputSchema, outputSchema } = codemodeTypesOf(declaration)

    return toDiscoveryTool({
      name: declaration.name,
      description: declaration.description,
      inputSchema,
      outputSchema,
    })
  }

  const offeredEntries = input.offered.map(toEntry)
  const extraTools = [...input.scriptOnly, ...input.deferred].map(toEntry)
  const pendingNamespaces = input.pendingNamespaces ?? []
  const namespacesByName = new Map<string, DiscoveryNamespace>()

  for (const tool of extraTools) {
    if (tool.namespace && !namespacesByName.has(tool.namespace)) {
      namespacesByName.set(tool.namespace, { name: tool.namespace })
    }
  }

  for (const pending of pendingNamespaces) {
    if (!namespacesByName.has(pending)) {
      namespacesByName.set(pending, {
        name: pending,
        description: 'Connecting MCP server; direct calls wait up to 60s for it to become ready.',
        pending: true,
      })
    }
  }

  const parts = [
    offeredToolsLine(offeredEntries),
    codemodeSection(
      { tools: extraTools, namespaces: [...namespacesByName.values()] },
      input.inlineBudget ?? DEFAULT_CODEMODE_INLINE_BUDGET,
    ),
  ].filter((part): part is string => Boolean(part))

  return parts.join('\n')
}

export const createDiscovery = (
  tools: CodemodeTool[],
  runtime: Runtime,
  pendingNamespaces: readonly string[] = [],
) => {
  const byName = new Map(tools.map((tool) => [tool.name, tool]))
  for (const tool of tools) {
    const alias = runtime.toCodemodeIdentifier(tool.name)
    if (!byName.has(alias)) {
      byName.set(alias, tool)
    }
  }

  const catalog = buildDiscoveryCatalog(tools, pendingNamespaces)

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

  const pendingItems = pendingNamespaces.map((namespace) => ({
    name: `${namespace}__*`,
    description: 'Connecting MCP namespace; direct calls wait up to 60s for it to become ready.',
    pending: true,
  }))

  const discoveryGlobal = (global: 'api' | 'describeNamespace'): CodemodeTool => ({
    name: global,
    spread: true,
    execute: (args) => discover(catalog, global, Array.isArray(args) ? args : [args]),
  })

  const globals: CodemodeTool[] = [
    { name: 'listTools', execute: () => [...tools.map(summary), ...pendingItems] },
    { name: 'searchTools', execute: search },
    {
      name: 'describeTool',
      execute: (value) => (Array.isArray(value) ? value.map(describe) : describe(value)),
    },
    discoveryGlobal('api'),
    discoveryGlobal('describeNamespace'),
  ]

  // QuickJS's proxy already picks close names. Only resolve suggestions from this script's catalog.
  const hint = (message: string) => {
    const match = /^tools\..+? does not exist\. Did you mean tools\.([\w$]+)/.exec(message)
    const tool = match && byName.get(match[1])
    return tool ? `\nSignature: ${signature(tool)}` : ''
  }
  return { globals, hint }
}
