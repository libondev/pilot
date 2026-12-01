import { ref } from 'vue'
import { electronApi } from '../../ipc/electron-api.js'

/** What the panel shows. A new view adds a kind here and one entry to the registry. */
export type PanelTarget =
  | { kind: 'file'; path: string }
  | { kind: 'changes'; containerId: string }
  | { kind: 'browser'; tab: string }
  /** One file's change in one turn: the checkpoint's "before" against the file as it is. */
  | {
      kind: 'turn-diff'
      sessionId: string
      seq: number
      path: string
      /** The turn started with the file clean, so its "before" is HEAD rather than a snapshot. */
      base?: 'head'
    }
  /** One conversation's context usage; `title` is what its tab shows. */
  | { kind: 'context'; sessionId: string; title: string }

export type PanelKind = PanelTarget['kind']

export interface PanelTab {
  id: string
  /** Identity for de-duplication: reopening the same resource focuses the tab it already has. */
  key: string
  kind: PanelKind
  title: string
  target: PanelTarget
}

const baseName = (path: string) => path.split(/[\\/]/).pop() ?? path

const keyOf = (target: PanelTarget) => {
  if (target.kind === 'changes') {
    return `changes:${target.containerId}`
  }

  if (target.kind === 'browser') {
    return 'browser'
  }

  if (target.kind === 'context') {
    return `context:${target.sessionId}`
  }

  return `${target.kind}:${target.path}`
}

/** A view named by its resource; the changes list, the browser and context page name themselves. */
const titleOf = (target: PanelTarget) => {
  if (target.kind === 'context') {
    return target.title
  }

  if (target.kind === 'file' || target.kind === 'turn-diff') {
    return baseName(target.path)
  }

  return ''
}

let nextId = 0

export const useRightPanel = (options: { reveal: () => void; conceal: () => void }) => {
  const tabs = ref<PanelTab[]>([])
  const activeId = ref('')

  const activate = (id: string) => {
    activeId.value = id
    options.reveal()
  }

  const open = (target: PanelTarget) => {
    const key = keyOf(target)
    const existing = tabs.value.find((tab) => tab.key === key)

    if (existing) {
      // A diff tab stands for the newest patch of that file, not the one it opened with
      existing.target = target
      // A conversation can be renamed while its tab stays open
      existing.title = titleOf(target)
      activate(existing.id)

      return existing
    }

    const tab: PanelTab = {
      id: `panel-tab-${++nextId}`,
      key,
      kind: target.kind,
      title: titleOf(target),
      target,
    }

    tabs.value = [...tabs.value, tab]
    activate(tab.id)

    return tab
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

  const openFromPicker = async () => {
    const path = await electronApi?.files.pick()

    if (path) {
      open({ kind: 'file', path })
    }
  }

  return { tabs, activeId, open, close, activate, openFromPicker }
}
