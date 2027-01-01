import type {
  ConnectionOverview,
  RemoteDirectoryResult,
  WorkspaceLocation,
  WslDistroListing,
} from '../../shared/workspace/connections.js'
import { computed, shallowRef } from 'vue'
import { electronApi as api } from '../ipc/electron-api.js'

export const connectionOverviews = shallowRef<ConnectionOverview[]>([])
export const wslDistros = shallowRef<WslDistroListing | null>(null)

const connectionById = computed(
  () => new Map(connectionOverviews.value.map((entry) => [entry.connection.id, entry])),
)

export const connectionOverviewOf = (id: string | undefined) =>
  id ? connectionById.value.get(id) : undefined

const applyOverview = (overview: ConnectionOverview) => {
  const index = connectionOverviews.value.findIndex(
    (entry) => entry.connection.id === overview.connection.id,
  )

  if (index === -1) {
    connectionOverviews.value = [...connectionOverviews.value, overview]
    return
  }

  const next = [...connectionOverviews.value]
  next[index] = overview
  connectionOverviews.value = next
}

let releases: (() => void)[] = []
let distrosRequest: Promise<WslDistroListing> | null = null

const releaseAll = () => {
  for (const release of releases) {
    release()
  }

  releases = []
}

const subscribe = () => {
  if (!api) {
    return
  }

  releaseAll()
  releases = [api.connections.onChange((next) => void (connectionOverviews.value = next))]
}

if (import.meta.hot) {
  import.meta.hot.dispose(releaseAll)
  import.meta.hot.accept(() => subscribe())
}

/** Loads the stored connection list; remote connections are established on demand. */
export const initConnections = async () => {
  subscribe()

  if (!api) {
    return
  }

  try {
    connectionOverviews.value = await api.connections.list()
  } catch {
    // The sidebar falls back to the container list; a failed read leaves connections unknown
  }
}

export const loadWslDistros = (refresh = false): Promise<WslDistroListing> => {
  if (!api) {
    return Promise.resolve({ available: false, distros: [] })
  }

  if (refresh) {
    distrosRequest = null
  }

  if (!distrosRequest) {
    distrosRequest = api.connections
      .distros()
      .then((result) => {
        wslDistros.value = result
        return result
      })
      .catch(() => {
        const fallback: WslDistroListing = { available: false, distros: [] }
        wslDistros.value = fallback
        return fallback
      })
  }

  return distrosRequest
}

const applyEnsure = async (
  call: () => Promise<ConnectionOverview | undefined> | undefined,
): Promise<ConnectionOverview | undefined> => {
  const overview = await call()

  if (overview) {
    applyOverview(overview)
  }

  return overview
}

export const ensureConnection = (id: string): Promise<ConnectionOverview | undefined> =>
  applyEnsure(() => api?.connections.ensure(id))

export const ensureWslConnection = (distro: string): Promise<ConnectionOverview | undefined> =>
  applyEnsure(() => api?.connections.ensureWsl(distro))

export const ensureOverview = async (id: string): Promise<ConnectionOverview | undefined> =>
  connectionOverviewOf(id) ?? (await ensureConnection(id).catch(() => undefined))

export const listRemoteDirs = async (
  location: WorkspaceLocation,
): Promise<RemoteDirectoryResult> => {
  if (!api) {
    return { ok: false, reason: 'unavailable' }
  }

  try {
    return await api.connections.listDirs(location)
  } catch {
    return { ok: false, reason: 'unavailable' }
  }
}
