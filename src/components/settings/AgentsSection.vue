<script setup lang="ts">
import type { AgentRow } from '../../../shared/agents/profile.js'
import { defineAsyncComponent } from 'vue'
import { useAgentCopy } from '../../composables/agents/use-agent-copy.js'
import { useAgents } from '../../composables/agents/use-agents.js'
import { isBuiltinAgentEnabled } from '../../composables/settings/builtin-resource-toggles.js'
import { useSettingsWorkspaces } from '../../composables/settings/use-settings-workspaces.js'
import { electronApi as api } from '../../ipc/electron-api.js'
import CatalogSection from './CatalogSection.vue'
import SettingRow from './SettingRow.vue'

const AgentEditorModal = defineAsyncComponent(() => import('./AgentEditorModal.vue'))

const { t } = useI18n()
const { nameOf, descriptionOf } = useAgentCopy()
const workspaces = useSettingsWorkspaces()
const { rows, error, refresh } = useAgents(workspaces)

const openFile = (path: string) => {
  void api?.agents.open(path)
}

const removeFile = async (path: string) => {
  await api?.agents.delete(path)
}

const summaryOf = (row: AgentRow) =>
  row.error || descriptionOf(row) || row.prompt.trim().split('\n')[0] || ''

const removeDescription = (row: AgentRow) =>
  t('settings.agents.removeDescription', { name: nameOf(row) })

const builtinToggleLabel = (row: AgentRow) =>
  t('settings.agents.builtinToggle', { name: nameOf(row) })

const editLabel = () => t('settings.agents.edit')
</script>

<template>
  <CatalogSection
    :title="t('settings.sections.agents.title')"
    :hint="t('settings.sections.agents.hint')"
    :rows="rows"
    :error="error"
    :refresh="refresh"
    :add-label="t('settings.agents.add')"
    :search-placeholder="t('settings.agents.search')"
    :no-match-text="t('settings.agents.noMatch')"
    :remove-title="t('settings.agents.removeTitle')"
    :remove-description="removeDescription"
    :remove-row="removeFile"
    :open-row="openFile"
    :name-of="nameOf"
    :description-of="descriptionOf"
    :summary-of="summaryOf"
    builtin-toggle-key="agentToggles"
    :is-builtin-enabled="isBuiltinAgentEnabled"
    :builtin-toggle-label="builtinToggleLabel"
    :edit-label="editLabel"
  >
    <template #before-list>
      <div class="divide-y rounded-lg border bg-background-100">
        <SettingRow :label="t('chat.agent.default')" :description="t('chat.agent.defaultHint')" />
      </div>
    </template>

    <template #editor="{ open, setOpen, editing, forking }">
      <AgentEditorModal
        :open="open"
        :agent="editing"
        :preset="forking"
        :workspaces="workspaces"
        @update:open="setOpen"
        @saved="refresh"
        @deleted="refresh"
      />
    </template>
  </CatalogSection>
</template>
