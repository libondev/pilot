<script setup lang="ts">
import type { SquadRow } from '../../../shared/squads/squad.js'
import { defineAsyncComponent } from 'vue'
import { isBuiltinSquadEnabled } from '../../composables/settings/builtin-resource-toggles.js'
import { useSettingsWorkspaces } from '../../composables/settings/use-settings-workspaces.js'
import { useSquadCopy } from '../../composables/squads/use-squad-copy.js'
import { useSquads } from '../../composables/squads/use-squads.js'
import { electronApi as api } from '../../ipc/electron-api.js'
import CatalogSection from './CatalogSection.vue'

const SquadEditorModal = defineAsyncComponent(() => import('./SquadEditorModal.vue'))

const { t } = useI18n()
const { nameOf, descriptionOf } = useSquadCopy()
const workspaces = useSettingsWorkspaces()
const { rows, error, refresh } = useSquads(workspaces)

const openFile = (path: string) => {
  void api?.squads.open(path)
}

const removeFile = async (path: string) => {
  await api?.squads.delete(path)
}

const summaryOf = (row: SquadRow) => {
  if (row.error) {
    return row.error
  }

  const memberCount = t('settings.squads.memberCount', { count: row.members.length })
  const description = descriptionOf(row)

  return description ? `${memberCount} · ${description}` : memberCount
}

const removeDescription = (row: SquadRow) =>
  t('settings.squads.removeDescription', { name: nameOf(row) })

const builtinToggleLabel = (row: SquadRow) =>
  t('settings.squads.builtinToggle', { name: nameOf(row) })

const editLabel = (row: SquadRow) =>
  row.source === 'builtin' ? t('settings.squads.viewTitle') : t('settings.squads.edit')
</script>

<template>
  <CatalogSection
    :title="t('settings.sections.squads.title')"
    :hint="t('settings.sections.squads.hint')"
    :rows="rows"
    :error="error"
    :refresh="refresh"
    :add-label="t('settings.squads.add')"
    :search-placeholder="t('settings.squads.search')"
    :no-match-text="t('settings.squads.noMatch')"
    :empty-text="t('settings.squads.empty')"
    :remove-title="t('settings.squads.removeTitle')"
    :remove-description="removeDescription"
    :remove-row="removeFile"
    :open-row="openFile"
    :name-of="nameOf"
    :description-of="descriptionOf"
    :summary-of="summaryOf"
    builtin-toggle-key="squadToggles"
    :is-builtin-enabled="isBuiltinSquadEnabled"
    :builtin-toggle-label="builtinToggleLabel"
    :edit-label="editLabel"
    builtin-readonly-view
  >
    <template #editor="{ open, setOpen, editing, forking }">
      <SquadEditorModal
        :open="open"
        :squad="editing"
        :preset="forking"
        :workspaces="workspaces"
        @update:open="setOpen"
        @saved="refresh"
        @deleted="refresh"
      />
    </template>
  </CatalogSection>
</template>
