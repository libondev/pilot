<script setup lang="ts">
import type { AgentRow } from '../../../shared/agents/profile.js'
import { computed, shallowRef } from 'vue'
import ITablerEye from '~icons/tabler/eye'
import ITablerFolderOpen from '~icons/tabler/folder-open'
import ITablerGitFork from '~icons/tabler/git-fork'
import ITablerPencil from '~icons/tabler/pencil'
import ITablerRefresh from '~icons/tabler/refresh'
import { useAgentCopy } from '../../composables/agents/use-agent-copy.js'
import { useAgents } from '../../composables/agents/use-agents.js'
import { useGroupTitle } from '../../composables/settings/use-group-title.js'
import { useSettingsWorkspaces } from '../../composables/settings/use-settings-workspaces.js'
import { errorText } from '../../i18n/errors.js'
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

const query = shallowRef('')
const open = shallowRef(false)
const editing = shallowRef<AgentRow | null>(null)
const forking = shallowRef<AgentRow | null>(null)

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

  try {
    await api.agents.delete(row.path)
    await refresh()
  } catch (cause) {
    error.value = errorText(cause)
  }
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
        v-if="rows.length > 1"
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
      <PPopconfirm
        trigger-selector="[data-remove-agent]"
        class="w-full"
        :heading="t('settings.agents.removeTitle')"
        :description="removeDescription()"
        :confirm-text="t('settings.agents.removeConfirm')"
        :cancel-text="t('settings.agents.cancel')"
        confirm-variant="error"
        position="bottom-end"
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
                  <PButton
                    v-if="canRemove(row)"
                    icon-only
                    size="xs"
                    variant="ghost"
                    class="text-red-900"
                    data-remove-agent
                    :title="t('settings.agents.remove')"
                    :aria-label="t('settings.agents.remove')"
                    :data-agent-confirm="
                      t('settings.agents.removeDescription', { name: nameOf(row) })
                    "
                    @click="removing = row"
                  >
                    <ITablerTrash />
                  </PButton>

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
      </PPopconfirm>

      <PAlert v-if="!filtered.length" :text="t('settings.agents.noMatch')" />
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
