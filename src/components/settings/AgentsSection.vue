<script setup lang="ts">
import type { AgentRow } from '../../../shared/agents/profile.js'
import { computed, defineAsyncComponent, shallowRef } from 'vue'
import ITablerEye from '~icons/tabler/eye'
import ITablerFolderOpen from '~icons/tabler/folder-open'
import ITablerGitFork from '~icons/tabler/git-fork'
import ITablerPencil from '~icons/tabler/pencil'
import ITablerRefresh from '~icons/tabler/refresh'
import { useAgentCopy } from '../../composables/agents/use-agent-copy.js'
import { useAgents } from '../../composables/agents/use-agents.js'
import {
  isBuiltinAgentEnabled,
  setBuiltinResourceEnabled,
} from '../../composables/settings/builtin-resource-toggles.js'
import { useActionError } from '../../composables/settings/use-action-error.js'
import { useGroupTitle } from '../../composables/settings/use-group-title.js'
import { useLazyModal } from '../../composables/settings/use-lazy-modal.js'
import { useSettingsWorkspaces } from '../../composables/settings/use-settings-workspaces.js'
import { groupByResourceScope } from '../../composables/settings/use-workspace-scope.js'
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
const { open, mounted: editorMounted } = useLazyModal()
const editing = shallowRef<AgentRow | null>(null)
const forking = shallowRef<AgentRow | null>(null)

const searchFieldsOf = (row: AgentRow) => [
  nameOf(row),
  agentDescriptionOf(row),
  row.name,
  row.description,
  row.prompt,
]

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

const groups = computed(() =>
  groupByResourceScope(
    rows.value,
    query.value,
    searchFieldsOf,
    {
      builtin: t('settings.agents.source.builtin'),
      global: t('settings.agents.source.global'),
    },
    headingOf,
  ),
)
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
                :label-class="
                  row.source === 'builtin' && !isBuiltinAgentEnabled(row)
                    ? 'line-through text-foreground-secondary'
                    : ''
                "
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

                  <PSwitch
                    v-if="row.source === 'builtin'"
                    :model-value="isBuiltinAgentEnabled(row)"
                    :aria-label="t('settings.agents.builtinToggle', { name: nameOf(row) })"
                    :title="t('settings.agents.builtinToggle', { name: nameOf(row) })"
                    @change="setBuiltinResourceEnabled('agentToggles', row.id, $event)"
                  />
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

      <PAlert v-if="query.trim() && !groups.length" :text="t('settings.agents.noMatch')" />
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
