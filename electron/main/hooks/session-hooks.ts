import type { HookEvent, HookMatcherGroup } from '../../../shared/hooks/types.js'

type Entry = {
  id: string
  groups: HookMatcherGroup[]
}

const sessions = new Map<string, Entry[]>()
const consumed = new Map<string, Set<string>>()
/** Sessions whose `SessionStart` already ran in this process. */
const started = new Set<string>()

export const hasSessionHooks = (sessionId: string) => sessions.has(sessionId)

export const hasSessionStarted = (sessionId: string) => started.has(sessionId)

export const markSessionStarted = (sessionId: string) => {
  if (sessionId) {
    started.add(sessionId)
  }
}

/** A cleared context reads as a fresh session: its `SessionStart` runs again. */
export const resetSessionStart = (sessionId: string) => {
  started.delete(sessionId)
}

export const setSessionHooks = (sessionId: string, entries: readonly Entry[]) => {
  sessions.set(
    sessionId,
    entries.map((entry) => ({ ...entry })),
  )
  consumed.delete(sessionId)
}

export const clearSessionHooks = (sessionId: string) => {
  sessions.delete(sessionId)
  consumed.delete(sessionId)
}

export const clearAllSessionHooks = () => {
  sessions.clear()
  consumed.clear()
  started.clear()
}

/**
 * Drops the registered handlers but keeps the "already started" mark: re-registering after a trust
 * change must not re-run `SessionStart` and push its context into the conversation a second time.
 */
export const clearSessionHookEntries = () => {
  sessions.clear()
  consumed.clear()
}

export const sessionGroupsFor = (event: HookEvent, sessionId: string): HookMatcherGroup[] => {
  const entries = sessions.get(sessionId) ?? []
  const spent = consumed.get(sessionId) ?? new Set<string>()

  return entries.flatMap((entry) =>
    entry.groups
      .filter(
        (group) =>
          group.id.startsWith(`${entry.id}:${event}:`) &&
          group.hooks.some((handler) => !handler.onceKey || !spent.has(handler.onceKey)),
      )
      .map((group) => ({
        ...group,
        hooks: group.hooks.filter((handler) => !handler.onceKey || !spent.has(handler.onceKey)),
      })),
  )
}

export const consumeOnceHandler = (handler: { onceKey?: string }, sessionId: string) => {
  if (!handler.onceKey) {
    return
  }

  const spent = consumed.get(sessionId) ?? new Set<string>()
  spent.add(handler.onceKey)
  consumed.set(sessionId, spent)
}
