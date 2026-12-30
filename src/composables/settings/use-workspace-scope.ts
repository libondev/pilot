import type { SettingsWorkspace } from '../../../shared/settings/workspaces.js'
import type { ComputedRef, Ref } from 'vue'
import { computed, shallowRef } from 'vue'
import { bestFuzzyScore } from '../../../shared/chat/fuzzy.js'

type ScopedRow = {
  source: 'workspace' | 'global' | 'builtin'
  workspace: { id: string; name: string } | null
}

type ScopedGroup<T> = { key: string; title: string; rows: T[] }

/** Fuzzy-filters rows and groups them builtin → global → each workspace. */
export const groupByResourceScope = <T extends ScopedRow>(
  rows: readonly T[],
  query: string,
  searchFieldsOf: (row: T) => readonly string[],
  labels: { builtin: string; global: string },
  headingOf: (title: string, count: number) => string,
): ScopedGroup<T>[] => {
  const q = query.trim()
  const matched = q
    ? rows.flatMap((row) => {
        const score = bestFuzzyScore(q, searchFieldsOf(row))

        return score ? [{ row, score }] : []
      })
    : rows.map((row) => ({ row, score: 0 }))

  const grouped = new Map<
    string,
    { key: string; title: string; matched: { row: T; score: number }[] }
  >()

  for (const entry of matched) {
    const row = entry.row
    const key = row.source === 'builtin' ? 'builtin' : (row.workspace?.id ?? '')
    let group = grouped.get(key)

    if (!group) {
      const title =
        row.source === 'builtin' ? labels.builtin : (row.workspace?.name ?? labels.global)

      group = { key, title, matched: [] }
      grouped.set(key, group)
    }

    group.matched.push(entry)
  }

  const rank = (group: ScopedGroup<T>) => {
    if (group.key === 'builtin') {
      return 0
    }

    return group.key === '' ? 1 : 2
  }

  return [...grouped.values()]
    .map((group) => ({
      key: group.key,
      title: group.title,
      rows: [...group.matched]
        .sort((left, right) => right.score - left.score)
        .map((entry) => entry.row),
    }))
    .sort((a, b) => rank(a) - rank(b))
    .map((group) => ({ ...group, title: headingOf(group.title, group.rows.length) }))
}

const globalTarget = 'global'
const workspacePrefix = 'workspace:'
const workspaceValue = (id: string) => `${workspacePrefix}${id}`

/** Shared target-workspace scope state for Agent, Squad, and Skill modals. */
export const useTargetWorkspaceScope = (
  workspaces: () => readonly SettingsWorkspace[],
  isNew: ComputedRef<boolean> | Ref<boolean>,
  options?: { labels?: { global?: string; workspace?: string } },
) => {
  const { t } = useI18n()
  const target = shallowRef<string>(globalTarget)

  const scope = computed<'global' | 'workspace'>(() =>
    target.value === globalTarget ? 'global' : 'workspace',
  )

  const targetWorkspace = computed(() => {
    if (target.value.startsWith(workspacePrefix)) {
      const id = target.value.slice(workspacePrefix.length)

      return workspaces().find((entry) => entry.id === id) ?? null
    }

    return null
  })

  const targetOptions = computed(() => {
    const items = workspaces().map((entry) => ({
      value: workspaceValue(entry.id),
      label: entry.name,
    }))

    return [
      { value: globalTarget, label: t(options?.labels?.global ?? 'settings.agents.target.global') },
      ...(items.length
        ? [
            {
              type: 'group' as const,
              label: t(options?.labels?.workspace ?? 'settings.agents.target.workspaceLabel'),
              options: items,
            },
          ]
        : []),
    ]
  })

  const workspaceMissing = computed(() => {
    const entry = targetWorkspace.value
    const count = entry?.locations?.length ?? entry?.roots.length ?? 0

    return isNew.value && scope.value === 'workspace' && count === 0
  })

  const initScope = (hasExisting: boolean, presetWorkspaceId?: string | null) => {
    const presetWorkspace = !hasExisting ? (presetWorkspaceId ?? null) : null
    const presetKnown = Boolean(
      presetWorkspace && workspaces().some((entry) => entry.id === presetWorkspace),
    )

    target.value = presetKnown && presetWorkspace ? workspaceValue(presetWorkspace) : globalTarget
  }

  return {
    target,
    scope,
    targetOptions,
    targetWorkspace,
    workspaceMissing,
    initScope,
  }
}
