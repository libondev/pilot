import type { McpServerDraft, McpServerInfo, McpState } from '../../shared/mcp/mcp-schema.js'
import { readonly, ref } from 'vue'
import { errorText } from '../i18n/errors.js'
import { whenApi } from '../ipc/action.js'
import { electronApi as api } from '../ipc/electron-api.js'
import { plain } from '../ipc/plain.js'

// The main process owns the connection, so this state is a mirror of what it reports; a change
// pushed by it (a server finishing its handshake) arrives through `onChange`.
const servers = ref<McpServerInfo[]>([])
const error = ref('')
const loading = ref(false)

export const mcpServers = readonly(servers)
export const mcpServersError = readonly(error)
export const mcpServersLoading = readonly(loading)

const apply = (state: McpState) => {
  servers.value = state.servers
  error.value = state.error ? errorText(state.error) : ''
}

let subscribed = false

const subscribe = () => {
  if (subscribed || !api) {
    return
  }

  subscribed = true
  api.mcp.onChange((state) => apply(state))
}

export const refreshMcpServers = async () => {
  if (!api) {
    return
  }

  subscribe()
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

export const saveMcpServer = async (draft: McpServerDraft) => {
  // The form keeps its values in a `ref`, so the payload has to stop being reactive here
  const next = await whenApi((api) => api.mcp.save(plain(draft)))

  if (next) {
    apply(next)
  }
}

export const deleteMcpServer = async (id: string) => {
  const next = await whenApi((api) => api.mcp.delete(id))

  if (next) {
    apply(next)
  }
}

export const restartMcpServer = async (id: string) => {
  const next = await whenApi((api) => api.mcp.restart(id))

  if (next) {
    apply(next)
  }
}

/** Resolves after the browser round trip, so the caller can keep the row busy until then. */
export const authorizeMcpServer = async (id: string) => {
  const next = await whenApi((api) => api.mcp.authorize(id))

  if (next) {
    apply(next)
  }
}
