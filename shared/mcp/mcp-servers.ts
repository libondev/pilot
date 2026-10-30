import type { JsonChange } from '../storage/json-file.js'
import type { McpServer, McpServerDraft } from './mcp-schema.js'
import { dataPath, patchJsonFile, readJson } from '../storage/json-file.js'
import { parseMcpServersFile } from './mcp-schema.js'

// A file of its own rather than a key in settings.json: the settings file is flat `module.name`
// pairs, while this is a structured list the user and other clients both edit.
const mcpServersFileName = 'mcp-servers.json'

export const mcpServersFile = () => dataPath(mcpServersFileName)

export const readMcpServers = (): McpServer[] => {
  const value = readJson<unknown>(mcpServersFile())

  if (value === undefined) {
    return []
  }

  return Object.entries(parseMcpServersFile(value)).map(([id, config]) => ({ id, ...config }))
}

/**
 * Patch instead of rewrite, so a comment or an entry this build does not understand survives. A
 * rename drops the old key in the same call: the key is the id, and keeping both would leave a
 * server nobody configured.
 */
export const saveMcpServer = (draft: McpServerDraft) => {
  const changes: JsonChange[] = []

  if (draft.previousId) {
    changes.push([['mcpServers', draft.previousId], undefined])
  }

  changes.push([['mcpServers', draft.id], draft.config])
  patchJsonFile(mcpServersFile(), changes)
}

export const deleteMcpServer = (id: string) => {
  patchJsonFile(mcpServersFile(), [[['mcpServers', id], undefined]])
}
