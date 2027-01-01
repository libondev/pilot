import type { McpServerDraft, McpServerInfo, McpState } from '../../shared/mcp/mcp-schema.js'
import { onScopeDispose, shallowReadonly, shallowRef } from 'vue'
import { errorText } from '../i18n/errors.js'
import { whenApi } from '../ipc/action.js'
import { electronApi as api } from '../ipc/electron-api.js'

// The main process owns the connection, so this state is a mirror of what it reports; a change
// pushed by it (a server finishing its handshake) arrives through `onChange`.
export const useMcpServers = () => {
  const servers = shallowRef<McpServerInfo[]>([])
  const error = shallowRef('')
  const loading = shallowRef(false)

  const apply = (state: McpState) => {
    servers.value = state.servers
    error.value = state.error ? errorText(state.error) : ''
  }

  const release = api?.mcp.onChange(apply)

  onScopeDispose(() => release?.())

  const refreshMcpServers = async () => {
    if (!api) {
      return
    }

    error.value = ''
    loading.value = true

    try {
      apply(await api.mcp.get())
    } catch (cause) {
      error.value = errorText(cause)
    } finally {
      loading.value = false
    }
  }

  const saveMcpServer = async (draft: McpServerDraft) => {
    // The form keeps its values in a `ref`, so the payload has to stop being reactive here
    const next = await whenApi((client) => client.mcp.save(draft))

    if (next) {
      apply(next)
    }
  }

  const deleteMcpServer = async (id: string) => {
    const next = await whenApi((client) => client.mcp.delete(id))

    if (next) {
      apply(next)
    }
  }

  const restartMcpServer = async (id: string) => {
    const next = await whenApi((client) => client.mcp.restart(id))

    if (next) {
      apply(next)
    }
  }

  /** Resolves after the browser round trip, so the caller can keep the row busy until then. */
  const authorizeMcpServer = async (id: string) => {
    const next = await whenApi((client) => client.mcp.authorize(id))

    if (next) {
      apply(next)
    }
  }

  return {
    mcpServers: shallowReadonly(servers),
    mcpServersError: shallowReadonly(error),
    mcpServersLoading: shallowReadonly(loading),
    refreshMcpServers,
    saveMcpServer,
    deleteMcpServer,
    restartMcpServer,
    authorizeMcpServer,
  }
}
