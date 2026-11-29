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

export const forgetDraft = (containerId: string) => {
  const next = { ...drafts() }

  delete next[containerId]
  void setSetting('draftIds', next)
}

/** Moves a draft id to the workspace its row was moved to, unless that one already has a draft. */
export const adoptDraftOf = (containerId: string, targetId: string) => {
  const current = drafts()
  const id = current[containerId]

  if (!id) {
    return
  }

  const next = { ...current }

  delete next[containerId]

  if (!next[targetId]) {
    next[targetId] = id
  }

  void setSetting('draftIds', next)
}
