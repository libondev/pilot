import type { ConnectionId } from '../../../shared/workspace/connections.js'
import { shallowRef } from 'vue'
import { fileNameOf } from '../../../shared/core/file-name.js'
import { isLocalConnectionId } from '../../../shared/workspace/connections.js'
import { electronApi } from '../../ipc/electron-api.js'

/** What the panel shows. A new view adds a kind here and one entry to the registry. */
export type PanelTarget =
  /** `internal` marks a file inside the app bundle: no path to show, copy or open. */
  | {
      kind: 'file'
      path: string
      connectionId?: ConnectionId
      line?: number
      column?: number
      internal?: boolean
    }
  | { kind: 'changes'; containerId: string }
  | { kind: 'browser'; tab: string }
  /** One file's change in one turn: the checkpoint's "before" against the file as it is. */
  | {
      kind: 'turn-diff'
      sessionId: string
      seq: number
      path: string
    }
  /** One conversation's context usage; `title` is what its tab shows. */
  | { kind: 'context'; sessionId: string; title: string }
  /** The conversation's child subagents; `title` is what its tab shows, the default being the view's name. */
  | { kind: 'subagents'; sessionId: string; shared?: boolean; title?: string; childId?: string }
  /** The usage overview over every conversation, archived ones included. */
  | { kind: 'usage' }
  /** The entry page with the open-file and open-browser actions. */
  | { kind: 'start' }

export type PanelKind = PanelTarget['kind']

export interface PanelTab {
  id: string
  /** Identity for de-duplication: reopening the same resource focuses the tab it already has. */
  key: string
  kind: PanelKind
  title: string
  target: PanelTarget
}

const keyOf = (target: PanelTarget) => {
  if (target.kind === 'changes') {
    return `changes:${target.containerId}`
  }

  if (target.kind === 'browser') {
    return `browser:${target.tab}`
  }

  if (target.kind === 'usage') {
    return 'usage'
  }

  if (target.kind === 'start') {
    return 'start'
  }

  if (target.kind === 'context') {
    return `context:${target.sessionId}`
  }

  if (target.kind === 'subagents') {
    return `subagents:${target.sessionId}`
  }

  if (target.kind === 'file' && target.connectionId && !isLocalConnectionId(target.connectionId)) {
    return `file:${target.connectionId}:${target.path}`
  }

  return `${target.kind}:${target.path}`
}

/** A view named by its resource; the changes list, the browser and context page name themselves. */
const titleOf = (target: PanelTarget) => {
  if (target.kind === 'context') {
    return target.title
  }

  if (target.kind === 'subagents') {
    return target.title ?? ''
  }

  if (target.kind === 'file' || target.kind === 'turn-diff') {
    return fileNameOf(target.path)
  }

  return ''
}

let nextId = 0

export const useRightPanel = (options: { reveal: () => void; conceal: () => void }) => {
  const tabs = shallowRef<PanelTab[]>([])
  const activeId = shallowRef('')

  const activate = (id: string) => {
    activeId.value = id
    options.reveal()
  }

  const ensure = (target: PanelTarget) => {
    const key = keyOf(target)
    const existing = tabs.value.find((tab) => tab.key === key)

    if (existing) {
      // A diff tab stands for the newest patch of that file, not the one it opened with
      // A conversation can be renamed while its tab stays open
      const updated = { ...existing, target, title: titleOf(target) }
      tabs.value = tabs.value.map((tab) => (tab.key === key ? updated : tab))

      return updated
    }

    const tab: PanelTab = {
      id: `panel-tab-${++nextId}`,
      key,
      kind: target.kind,
      title: titleOf(target),
      target,
    }

    tabs.value = [...tabs.value, tab]

    return tab
  }

  const open = (target: PanelTarget) => {
    const tab = ensure(target)

    activate(tab.id)

    return tab
  }

  const setTitle = (id: string, title: string) => {
    const tab = tabs.value.find((entry) => entry.id === id)

    if (tab && tab.title !== title) {
      tabs.value = tabs.value.map((entry) => (entry.id === id ? { ...entry, title } : entry))
    }
  }

  // Closing the last tab hides the column rather than leaving an empty one paying for its width
  const close = (id: string) => {
    const index = tabs.value.findIndex((tab) => tab.id === id)

    if (index < 0) {
      return
    }

    const next = tabs.value.filter((tab) => tab.id !== id)

    tabs.value = next

    if (activeId.value === id) {
      activeId.value = next[Math.min(index, next.length - 1)]?.id ?? ''
    }

    if (!next.length) {
      options.conceal()
    }
  }

  const openStart = () => open({ kind: 'start' })

  const openFromPicker = async () => {
    const path = await electronApi?.files.pick()

    if (path) {
      open({ kind: 'file', path })
    }
  }

  return { tabs, activeId, open, ensure, setTitle, close, activate, openStart, openFromPicker }
}
