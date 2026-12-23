<script setup lang="ts">
import type { AgentRow } from '../../../shared/agents/profile.js'
import { computed, defineAsyncComponent, shallowRef, watch } from 'vue'
import ITablerEye from '~icons/tabler/eye'
import ITablerFolderOpen from '~icons/tabler/folder-open'
import ITablerGitFork from '~icons/tabler/git-fork'
import ITablerPencil from '~icons/tabler/pencil'
import ITablerRefresh from '~icons/tabler/refresh'
import { bestFuzzyScore } from '../../../shared/chat/fuzzy.js'
import { useAgentCopy } from '../../composables/agents/use-agent-copy.js'
import { useAgents } from '../../composables/agents/use-agents.js'
import { useActionError } from '../../composables/settings/use-action-error.js'
import { useGroupTitle } from '../../composables/settings/use-group-title.js'
import { useSettingsWorkspaces } from '../../composables/settings/use-settings-workspaces.js'
import { electronApi as api } from '../../ipc/electron-api.js'
import RemoveButton from './RemoveButton.vue'
import RemoveConfirm from './RemoveConfirm.vue'
import SettingRow from './SettingRow.vue'
import SettingsSection from './SettingsSection.vue'

const AgentEditorModal = defineAsyncComponent(() => import('./AgentEditorModal.vue'))

// One row per agent file, grouped by the scope that offers it. The default agent is the global
// configuration itself: a row here, but with no file and no editor — Tools, Skills and Instructions
// are where it changes.

const { t } = useI18n()
const { nameOf, descriptionOf: agentDescriptionOf } = useAgentCopy()

const workspaces = useSettingsWorkspaces()
const { rows, error, refresh } = useAgents(workspaces)
const { run } = useActionError()

const headingOf = useGroupTitle()

const query = shallowRef('')
const open = shallowRef(false)
const editorMounted = shallowRef(false)
const editing = shallowRef<AgentRow | null>(null)
const forking = shallowRef<AgentRow | null>(null)

watch(open, (visible) => {
  if (visible) {
    editorMounted.value = true
  }
})

const searchFieldsOf = (row: AgentRow) => [
  nameOf(row),
  agentDescriptionOf(row),
  row.name,
  row.description,
  row.prompt,
]

type ScoredAgent = { row: AgentRow; score: number }

const matched = computed<ScoredAgent[]>(() => {
  const q = query.value.trim()

  if (!q) {
    return rows.value.map((row) => ({ row, score: 0 }))
  }

  return rows.value.flatMap((row) => {
    const score = bestFuzzyScore(q, searchFieldsOf(row))

    return score ? [{ row, score }] : []
  })
})

const add = () => {
  editing.value = null
  forking.value = null
  open.value = true
}

const edit = (row: AgentRow) => {
  editing.value = row
  forking.value = null
  open.value = true
}

const fork = (row: AgentRow) => {
  editing.value = null
  forking.value = row
  open.value = true
}

const openFile = (path: string) => {
  void api?.agents.open(path)
}

// A builtin lives in the app bundle and a workspace agent belongs to the repository, so only the
// user's own file is the window's to remove
const canRemove = (row: AgentRow) => row.source === 'global' && row.writable

const removing = shallowRef<AgentRow | null>(null)

const removeDescription = () =>
  t('settings.agents.removeDescription', { name: removing.value ? nameOf(removing.value) : '' })

const confirmRemove = async () => {
  const row = removing.value

  if (!row || !api) {
    return
  }

  const client = api
  const failed = await run(() => client.agents.delete(row.path))

  if (!failed) {
    await refresh()
  }
}

const summaryOf = (row: AgentRow) =>
  row.error || agentDescriptionOf(row) || row.prompt.trim().split('\n')[0] || ''

type AgentGroup = { key: string; title: string; rows: AgentRow[] }

const groups = computed<AgentGroup[]>(() => {
  const grouped = new Map<string, { key: string; title: string; matched: ScoredAgent[] }>()

  for (const entry of matched.value) {
    const row = entry.row
    const key = row.source === 'builtin' ? 'builtin' : (row.workspace?.id ?? '')
    let group = grouped.get(key)

    if (!group) {
      const title =
        row.source === 'builtin'
          ? t('settings.agents.source.builtin')
          : (row.workspace?.name ?? t('settings.agents.source.global'))

      group = { key, title, matched: [] }
      grouped.set(key, group)
    }

    group.matched.push(entry)
  }

  const list = [...grouped.values()].map((group) => ({
    key: group.key,
    title: group.title,
    rows: [...group.matched]
      .sort((left, right) => right.score - left.score)
      .map((entry) => entry.row),
  }))

  // Built-in, then the user's own, then each workspace: the order reads from the bundle outwards
  const rank = (group: AgentGroup) => {
    if (group.key === 'builtin') {
      return 0
    }

    return group.key === '' ? 1 : 2
  }

  return list
    .sort((a, b) => rank(a) - rank(b))
    .map((group) => ({ ...group, title: headingOf(group.title, group.rows.length) }))
})
</script>

<template>
  <SettingsSection
    :title="t('settings.sections.agents.title')"
    :hint="t('settings.sections.agents.hint')"
  >
    <template #actions>
      <PButton
        icon-only
        :title="t('settings.refresh')"
        :aria-label="t('settings.refresh')"
        @click="refresh"
      >
        <ITablerRefresh />
      </PButton>

      <PButton variant="primary" @click="add">{{ t('settings.agents.add') }}</PButton>
    </template>

    <template #search>
      <PInputSearch
        v-model="query"
        :placeholder="t('settings.agents.search')"
        :aria-label="t('settings.agents.search')"
      />
    </template>

    <PAlert v-if="error" variant="error" :text="error" />

    <div class="divide-y rounded-lg border bg-background-100">
      <SettingRow :label="t('chat.agent.default')" :description="t('chat.agent.defaultHint')" />
    </div>

    <div v-if="rows.length" class="flex flex-col gap-2">
      <RemoveConfirm
        trigger="[data-remove-agent]"
        :heading="t('settings.agents.removeTitle')"
        :description="removeDescription()"
        :confirm-text="t('settings.agents.removeConfirm')"
        :cancel-text="t('settings.agents.cancel')"
        @confirm="confirmRemove"
      >
        <div class="flex flex-col gap-2 w-full">
          <div v-for="group in groups" :key="group.key" class="flex flex-col gap-2">
            <h3 class="text-xs text-foreground-secondary">
              {{ group.title }}
            </h3>

            <div class="divide-y rounded-lg border bg-background-100">
              <SettingRow
                v-for="row in group.rows"
                :key="row.path"
                :label="nameOf(row)"
                :description="summaryOf(row)"
              >
                <template #badge>
                  <PTag v-if="row.error" variant="red-subtle">
                    {{ t('settings.agents.invalid') }}
                  </PTag>
                  <PTag v-else-if="row.shadowedBy" variant="gray-subtle">
                    {{ t('settings.agents.shadowed') }}
                  </PTag>
                </template>

                <template #default>
                  <RemoveButton
                    v-if="canRemove(row)"
                    data-remove-agent
                    :label="t('settings.agents.remove')"
                    :confirm="t('settings.agents.removeDescription', { name: nameOf(row) })"
                    @click="removing = row"
                  />

                  <PButton
                    v-if="!row.error"
                    icon-only
                    size="xs"
                    variant="ghost"
                    :title="t('settings.agents.fork')"
                    :aria-label="t('settings.agents.fork')"
                    @click="fork(row)"
                  >
                    <ITablerGitFork />
                  </PButton>

                  <PButton
                    v-if="!row.error"
                    icon-only
                    size="xs"
                    variant="ghost"
                    :title="
                      row.source === 'builtin'
                        ? t('settings.agents.viewTitle')
                        : t('settings.agents.edit')
                    "
                    :aria-label="
                      row.source === 'builtin'
                        ? t('settings.agents.viewTitle')
                        : t('settings.agents.edit')
                    "
                    @click="edit(row)"
                  >
                    <ITablerEye v-if="row.source === 'builtin'" />
                    <ITablerPencil v-else />
                  </PButton>

                  <PButton
                    v-if="row.source !== 'builtin'"
                    icon-only
                    size="xs"
                    variant="ghost"
                    :title="t('settings.agents.openFile')"
                    :aria-label="t('settings.agents.openFile')"
                    @click="openFile(row.path)"
                  >
                    <ITablerFolderOpen />
                  </PButton>
                </template>

                <template v-if="row.shadowedBy" #note>
                  <p class="text-xs text-foreground-secondary">
                    {{ t('settings.agents.shadowedBy') }}
                  </p>
                </template>
              </SettingRow>
            </div>
          </div>
        </div>
      </RemoveConfirm>

      <PAlert v-if="query.trim() && !matched.length" :text="t('settings.agents.noMatch')" />
    </div>

    <AgentEditorModal
      v-if="editorMounted"
      v-model:open="open"
      :agent="editing"
      :preset="forking"
      :workspaces="workspaces"
      @saved="refresh"
      @deleted="refresh"
    />
  </SettingsSection>
</template>
