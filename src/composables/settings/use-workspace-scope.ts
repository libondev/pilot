import type { SettingsWorkspace } from '../../../shared/settings/workspaces.js'
import type { ComputedRef, Ref } from 'vue'
import { computed, shallowRef } from 'vue'
import { bestFuzzyScore } from '../../../shared/chat/fuzzy.js'
import { lastChat } from '../chat/state.js'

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

/** Shared target-workspace scope state for Agent, Squad, and Skill modals. */
export const useTargetWorkspaceScope = (
  workspaces: () => readonly SettingsWorkspace[],
  isNew: ComputedRef<boolean> | Ref<boolean>,
  options?: { scopeLabels?: { global: string; workspace: string } },
) => {
  const { t } = useI18n()
  const scope = shallowRef<'global' | 'workspace'>('global')
  const workspaceId = shallowRef('')

  const scopeOptions = computed(() => [
    { value: 'global', label: t(options?.scopeLabels?.global ?? 'settings.agents.target.global') },
    {
      value: 'workspace',
      label: t(options?.scopeLabels?.workspace ?? 'settings.agents.target.workspace'),
    },
  ])

  const workspaceOptions = computed(() =>
    workspaces().map((entry) => ({ value: entry.id, label: entry.name })),
  )

  const targetWorkspace = computed(
    () => workspaces().find((entry) => entry.id === workspaceId.value) ?? null,
  )

  const workspaceMissing = computed(() => {
    const target = targetWorkspace.value
    const count = target?.locations?.length ?? target?.roots.length ?? 0

    return isNew.value && scope.value === 'workspace' && count === 0
  })

  const initScope = (hasExisting: boolean, presetWorkspaceId?: string | null) => {
    const list = workspaces()
    const recent = lastChat.value?.containerId
    const known = list.some((entry) => entry.id === recent)
    const presetWorkspace = !hasExisting ? (presetWorkspaceId ?? null) : null
    const presetKnown = list.some((entry) => entry.id === presetWorkspace)

    scope.value = presetKnown ? 'workspace' : 'global'

    if (presetKnown) {
      workspaceId.value = presetWorkspace ?? ''
    } else if (known) {
      workspaceId.value = recent ?? ''
    } else {
      workspaceId.value = list[0]?.id ?? ''
    }
  }

  return {
    scope,
    workspaceId,
    scopeOptions,
    workspaceOptions,
    targetWorkspace,
    workspaceMissing,
    initScope,
  }
}
