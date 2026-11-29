<script setup lang="ts">
import type { AgentRow } from '../../../shared/agents/profile.js'
import { computed, ref } from 'vue'
import ITablerEye from '~icons/tabler/eye'
import ITablerFolderOpen from '~icons/tabler/folder-open'
import ITablerGitFork from '~icons/tabler/git-fork'
import ITablerPencil from '~icons/tabler/pencil'
import ITablerRefresh from '~icons/tabler/refresh'
import { useAgentCopy } from '../../composables/agents/use-agent-copy.js'
import { useAgents } from '../../composables/agents/use-agents.js'
import { useGroupTitle } from '../../composables/settings/use-group-title.js'
import { useSettingsWorkspaces } from '../../composables/settings/use-settings-workspaces.js'
import { electronApi as api } from '../../ipc/electron-api.js'
import AgentEditorModal from './AgentEditorModal.vue'
import SettingRow from './SettingRow.vue'
import SettingsSection from './SettingsSection.vue'

// One row per agent file, grouped by the scope that offers it. The default agent is the global
// configuration itself: a row here, but with no file and no editor — Tools, Skills and Instructions
// are where it changes.

const { t } = useI18n()
const { nameOf, descriptionOf: agentDescriptionOf } = useAgentCopy()

const workspaces = useSettingsWorkspaces()
const { rows, error, refresh } = useAgents(workspaces)

const headingOf = useGroupTitle()

const query = ref('')
const open = ref(false)
const editing = ref<AgentRow | null>(null)
const forking = ref<AgentRow | null>(null)

const filtered = computed(() => {
  const q = query.value.trim().toLowerCase()

  if (!q) {
    return rows.value
  }

  return rows.value.filter((row) =>
    `${nameOf(row)} ${agentDescriptionOf(row)} ${row.name} ${row.description} ${row.prompt}`
      .toLowerCase()
      .includes(q),
  )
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

const summaryOf = (row: AgentRow) =>
  row.error || agentDescriptionOf(row) || row.prompt.trim().split('\n')[0] || ''

type AgentGroup = { key: string; title: string; rows: AgentRow[] }

const groups = computed<AgentGroup[]>(() => {
  const grouped = new Map<string, AgentGroup>()

  for (const row of filtered.value) {
    const key = row.source === 'builtin' ? 'builtin' : (row.workspace?.id ?? '')
    let group = grouped.get(key)

    if (!group) {
      const title =
        row.source === 'builtin'
          ? t('settings.agents.source.builtin')
          : (row.workspace?.name ?? t('settings.agents.source.global'))

      group = { key, title, rows: [] }
      grouped.set(key, group)
    }

    group.rows.push(row)
  }

  const list = [...grouped.values()]

  return [
    ...list.filter((group) => group.key === ''),
    ...list.filter((group) => group.key !== ''),
  ].map((group) => ({ ...group, title: headingOf(group.title, group.rows.length) }))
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

    <PNote v-if="error" variant="error" :text="error" />

    <div class="divide-y rounded-lg border bg-background-100">
      <SettingRow :label="t('chat.agent.default')" :description="t('chat.agent.defaultHint')" />
    </div>

    <div v-if="rows.length" class="flex flex-col gap-2">
      <PSearchInput
        v-if="rows.length > 1"
        v-model="query"
        :placeholder="t('settings.agents.search')"
        :aria-label="t('settings.agents.search')"
      />

      <div v-for="group in groups" :key="group.key" class="flex flex-col gap-2">
        <h3 class="text-xs font-medium text-foreground-secondary">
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
              <PBadge v-if="row.error" variant="red-subtle">
                {{ t('settings.agents.invalid') }}
              </PBadge>
              <PBadge v-else-if="row.shadowedBy" variant="gray-subtle">
                {{ t('settings.agents.shadowed') }}
              </PBadge>
            </template>

            <template #default>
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

      <PNote v-if="!filtered.length" :text="t('settings.agents.noMatch')" />
    </div>

    <AgentEditorModal
      v-model:open="open"
      :agent="editing"
      :preset="forking"
      :workspaces="workspaces"
      @saved="refresh"
      @deleted="refresh"
    />
  </SettingsSection>
</template>
