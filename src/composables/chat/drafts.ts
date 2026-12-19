import { electronApi as api } from '../../ipc/electron-api.js'
import { appSettings, setSetting } from '../use-app-settings.js'

/**
 * The empty conversation each workspace is on its way to: its id is fixed from the start, so its URL is
 * an ordinary session URL and the first message only stores it under that id.
 */

/** Written through the settings file, which the app has loaded before the first route is resolved. */
const drafts = () => appSettings.value.draftIds

export const draftIdFor = (containerId: string) => {
  const existing = drafts()[containerId]

  if (existing) {
    return existing
  }

  const id = crypto.randomUUID()

  void setSetting('draftIds', { ...drafts(), [containerId]: id })

  return id
}

/** The workspace a draft id belongs to; undefined for an id that names a stored conversation. */
export const draftContainerOf = (id: string) =>
  Object.entries(drafts()).find(([, draft]) => draft === id)?.[0]

/** Deletes every mapping that points at this draft id. */
export const forgetDraft = (id: string) => {
  const next = Object.fromEntries(Object.entries(drafts()).filter(([, draftId]) => draftId !== id))

  void setSetting('draftIds', next)
}

/** Moves a draft id to the workspace it now belongs to; replacedId is that workspace's old draft. */
export const moveDraft = async (id: string, target: string, replacedId?: string) => {
  const next = Object.fromEntries(
    Object.entries(drafts()).filter(([, draftId]) => draftId !== id && draftId !== replacedId),
  )

  next[target] = id
  await setSetting('draftIds', next)

  return appSettings.value.draftIds[target] === id
}

/** Drops a draft row and its pictures; the mapping is removed separately. */
export const clearDraftRow = async (id: string, containerId: string) => {
  if (!api) {
    return
  }

  await Promise.all([
    api.chat.saveDraft(id, '', containerId, null, null),
    api.chat.saveDraftImages(id, []),
  ])
}

/** Moves a draft id to the workspace its row was moved to, replacing that workspace's own draft. */
export const adoptDraftOf = (containerId: string, targetId: string) => {
  const current = drafts()
  const id = current[containerId]

  if (!id) {
    return
  }

  const next = { ...current }

  delete next[containerId]
  next[targetId] = id

  void setSetting('draftIds', next)
}
