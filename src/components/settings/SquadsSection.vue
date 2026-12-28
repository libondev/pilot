<script setup lang="ts">
import type { SquadRow } from '../../../shared/squads/squad.js'
import { computed, defineAsyncComponent, shallowRef } from 'vue'
import ITablerEye from '~icons/tabler/eye'
import ITablerFolderOpen from '~icons/tabler/folder-open'
import ITablerGitFork from '~icons/tabler/git-fork'
import ITablerPencil from '~icons/tabler/pencil'
import ITablerRefresh from '~icons/tabler/refresh'
import {
  isBuiltinSquadEnabled,
  setBuiltinResourceEnabled,
} from '../../composables/settings/builtin-resource-toggles.js'
import { useActionError } from '../../composables/settings/use-action-error.js'
import { useGroupTitle } from '../../composables/settings/use-group-title.js'
import { useLazyModal } from '../../composables/settings/use-lazy-modal.js'
import { useSettingsWorkspaces } from '../../composables/settings/use-settings-workspaces.js'
import { groupByResourceScope } from '../../composables/settings/use-workspace-scope.js'
import { useSquadCopy } from '../../composables/squads/use-squad-copy.js'
import { useSquads } from '../../composables/squads/use-squads.js'
import { electronApi as api } from '../../ipc/electron-api.js'
import RemoveButton from './RemoveButton.vue'
import RemoveConfirm from './RemoveConfirm.vue'
import SettingRow from './SettingRow.vue'
import SettingsSection from './SettingsSection.vue'

const SquadEditorModal = defineAsyncComponent(() => import('./SquadEditorModal.vue'))

const { t } = useI18n()
const { nameOf, descriptionOf } = useSquadCopy()
const workspaces = useSettingsWorkspaces()
const { rows, error, refresh } = useSquads(workspaces)
const { run } = useActionError()
const headingOf = useGroupTitle()

const query = shallowRef('')
const { open, mounted: editorMounted } = useLazyModal()
const editing = shallowRef<SquadRow | null>(null)
const forking = shallowRef<SquadRow | null>(null)

const searchFieldsOf = (row: SquadRow) => [
  nameOf(row),
  descriptionOf(row),
  row.name,
  row.description,
  row.prompt,
]

const add = () => {
  editing.value = null
  forking.value = null
  open.value = true
}

const edit = (row: SquadRow) => {
  editing.value = row
  forking.value = null
  open.value = true
}

const fork = (row: SquadRow) => {
  editing.value = null
  forking.value = row
  open.value = true
}

const openFile = (path: string) => {
  void api?.squads.open(path)
}

const canRemove = (row: SquadRow) => row.source !== 'builtin' && row.writable

const canReveal = (row: SquadRow) => row.source !== 'builtin' && row.canReveal !== false

const removing = shallowRef<SquadRow | null>(null)

const removeDescription = () =>
  t('settings.squads.removeDescription', { name: removing.value ? nameOf(removing.value) : '' })

const confirmRemove = async () => {
  const row = removing.value

  if (!row || !api) {
    return
  }

  const client = api
  const failed = await run(() => client.squads.delete(row.path))

  if (!failed) {
    await refresh()
  }
}

const summaryOf = (row: SquadRow) => {
  if (row.error) {
    return row.error
  }

  const memberCount = t('settings.squads.memberCount', { count: row.members.length })
  const description = descriptionOf(row)

  return description ? `${memberCount} · ${description}` : memberCount
}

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
    :title="t('settings.sections.squads.title')"
    :hint="t('settings.sections.squads.hint')"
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

      <PButton variant="primary" @click="add">{{ t('settings.squads.add') }}</PButton>
    </template>

    <template #search>
      <PInputSearch
        v-model="query"
        :placeholder="t('settings.squads.search')"
        :aria-label="t('settings.squads.search')"
      />
    </template>

    <PAlert v-if="error" variant="error" :text="error" />

    <div v-if="rows.length" class="flex flex-col gap-2">
      <RemoveConfirm
        trigger="[data-remove-squad]"
        :heading="t('settings.squads.removeTitle')"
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
                  row.source === 'builtin' && !isBuiltinSquadEnabled(row)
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
                    data-remove-squad
                    :label="t('settings.agents.remove')"
                    :confirm="t('settings.squads.removeDescription', { name: nameOf(row) })"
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
                        ? t('settings.squads.viewTitle')
                        : t('settings.squads.edit')
                    "
                    :aria-label="
                      row.source === 'builtin'
                        ? t('settings.squads.viewTitle')
                        : t('settings.squads.edit')
                    "
                    @click="edit(row)"
                  >
                    <ITablerEye v-if="row.source === 'builtin'" />
                    <ITablerPencil v-else />
                  </PButton>

                  <PButton
                    v-if="canReveal(row)"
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
                    :model-value="isBuiltinSquadEnabled(row)"
                    :aria-label="t('settings.squads.builtinToggle', { name: nameOf(row) })"
                    :title="t('settings.squads.builtinToggle', { name: nameOf(row) })"
                    @change="setBuiltinResourceEnabled('squadToggles', row.id, $event)"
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

      <PAlert v-if="query.trim() && !groups.length" :text="t('settings.squads.noMatch')" />
    </div>

    <p v-else class="text-sm text-foreground-secondary">
      {{ t('settings.squads.empty') }}
    </p>

    <SquadEditorModal
      v-if="editorMounted"
      v-model:open="open"
      :squad="editing"
      :preset="forking"
      :workspaces="workspaces"
      @saved="refresh"
      @deleted="refresh"
    />
  </SettingsSection>
</template>
