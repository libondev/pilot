import type { ChatSubagentSummary } from '../../../shared/chat/chat.js'
import type { ListOption, ListOptionGroup, ListOptions } from 'pxd'

const isActive = (item: ChatSubagentSummary) => item.running || Boolean(item.waiting)

export const partitionSubagentHeader = (
  items: readonly ChatSubagentSummary[],
  selectedId: string,
): {
  collapsed: boolean
  inlineItems: ChatSubagentSummary[]
  archivedItems: ChatSubagentSummary[]
  archivedOptions: ListOptions
} => {
  const indexById = new Map(items.map((item, index) => [item.id, index] as const))
  const archivedItems = items
    .filter((item) => !isActive(item))
    .sort(
      (left, right) =>
        right.updatedAt.localeCompare(left.updatedAt) ||
        (indexById.get(right.id) ?? 0) - (indexById.get(left.id) ?? 0),
    )
  const collapsed = items.length > 2 && archivedItems.length >= 2
  const inlineItems = collapsed
    ? items.filter((item) => isActive(item) || item.id === selectedId)
    : [...items]

  const grouped = new Map<string, ListOption[]>()

  for (const item of archivedItems) {
    const label = item.agentName || item.agentId || 'Member'
    const option: ListOption = { value: item.id, label: item.title }
    const existing = grouped.get(label)

    if (existing) {
      existing.push(option)
    } else {
      grouped.set(label, [option])
    }
  }

  const archivedOptions: ListOptions =
    grouped.size > 1
      ? [...grouped.entries()].map(([label, options]): ListOptionGroup => ({
          type: 'group',
          label,
          options,
        }))
      : ([...grouped.values()][0] ?? [])

  return { collapsed, inlineItems, archivedItems, archivedOptions }
}
