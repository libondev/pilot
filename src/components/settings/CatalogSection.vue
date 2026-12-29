<script lang="ts">
type CatalogItem = {
  id: string
  path: string
  name: string
  description: string
  prompt: string
  source: 'workspace' | 'global' | 'builtin'
  workspace: { id: string; name: string } | null
  writable: boolean
  canReveal?: boolean
  shadowedBy?: string
  error?: string
}
</script>

<script setup lang="ts" generic="T extends CatalogItem">
import { computed, shallowRef } from 'vue'
import ITablerEye from '~icons/tabler/eye'
import ITablerFolderOpen from '~icons/tabler/folder-open'
import ITablerGitFork from '~icons/tabler/git-fork'
import ITablerPencil from '~icons/tabler/pencil'
import ITablerRefresh from '~icons/tabler/refresh'
import { setBuiltinResourceEnabled } from '../../composables/settings/builtin-resource-toggles.js'
import { useActionError } from '../../composables/settings/use-action-error.js'
import { useGroupTitle } from '../../composables/settings/use-group-title.js'
import { useLazyModal } from '../../composables/settings/use-lazy-modal.js'
import { groupByResourceScope } from '../../composables/settings/use-workspace-scope.js'
import RemoveButton from './RemoveButton.vue'
import RemoveConfirm from './RemoveConfirm.vue'
import SettingRow from './SettingRow.vue'
import SettingsSection from './SettingsSection.vue'

const props = defineProps<{
  title: string
  hint: string
  rows: readonly T[]
  error: string
  refresh: () => Promise<void> | void
  addLabel: string
  searchPlaceholder: string
  noMatchText: string
  emptyText?: string
  removeTitle: string
  removeDescription: (row: T) => string
  removeRow: (path: string) => Promise<void>
  openRow: (path: string) => void
  nameOf: (row: T) => string
  descriptionOf: (row: T) => string
  summaryOf: (row: T) => string
  builtinToggleKey: 'agentToggles' | 'squadToggles'
  isBuiltinEnabled: (row: T) => boolean
  builtinToggleLabel: (row: T) => string
  editLabel: (row: T) => string
  builtinReadonlyView?: boolean
}>()

const { t } = useI18n()
const { run } = useActionError()
const headingOf = useGroupTitle()

const query = shallowRef('')
const { open, mounted: editorMounted } = useLazyModal()
const editing = shallowRef<T | null>(null)
const forking = shallowRef<T | null>(null)
const removing = shallowRef<T | null>(null)

const setOpen = (value: boolean) => {
  open.value = value
}

const searchFieldsOf = (row: T) => [
  props.nameOf(row),
  props.descriptionOf(row),
  row.name,
  row.description,
  row.prompt,
]

const add = () => {
  editing.value = null
  forking.value = null
  open.value = true
}

const edit = (row: T) => {
  editing.value = row
  forking.value = null
  open.value = true
}

const fork = (row: T) => {
  editing.value = null
  forking.value = row
  open.value = true
}

const canRemove = (row: T) => row.source !== 'builtin' && row.writable

const canReveal = (row: T) => row.source !== 'builtin' && row.canReveal !== false

const confirmRemove = async () => {
  const row = removing.value

  if (!row) {
    return
  }

  const failed = await run(() => props.removeRow(row.path))

  if (!failed) {
    await props.refresh()
  }
}

const groups = computed(() =>
  groupByResourceScope(
    props.rows,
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
  <SettingsSection :title="title" :hint="hint">
    <template #actions>
      <PButton
        icon-only
        :title="t('settings.refresh')"
        :aria-label="t('settings.refresh')"
        @click="refresh"
      >
        <ITablerRefresh />
      </PButton>

      <PButton variant="primary" @click="add">{{ addLabel }}</PButton>
    </template>

    <template #search>
      <PInputSearch
        v-model="query"
        :placeholder="searchPlaceholder"
        :aria-label="searchPlaceholder"
      />
    </template>

    <PAlert v-if="error" variant="error" :text="error" />

    <slot name="before-list" />

    <div v-if="rows.length" class="flex flex-col gap-2">
      <RemoveConfirm
        trigger="[data-remove-catalog]"
        :heading="removeTitle"
        :description="removing ? removeDescription(removing) : ''"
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
                  row.source === 'builtin' && !isBuiltinEnabled(row)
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
                    data-remove-catalog
                    :label="t('settings.agents.remove')"
                    :confirm="removeDescription(row)"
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
                    :title="editLabel(row)"
                    :aria-label="editLabel(row)"
                    @click="edit(row)"
                  >
                    <ITablerEye v-if="builtinReadonlyView && row.source === 'builtin'" />
                    <ITablerPencil v-else />
                  </PButton>

                  <PButton
                    v-if="canReveal(row)"
                    icon-only
                    size="xs"
                    variant="ghost"
                    :title="t('settings.agents.openFile')"
                    :aria-label="t('settings.agents.openFile')"
                    @click="openRow(row.path)"
                  >
                    <ITablerFolderOpen />
                  </PButton>

                  <PSwitch
                    v-if="row.source === 'builtin'"
                    :model-value="isBuiltinEnabled(row)"
                    :aria-label="builtinToggleLabel(row)"
                    :title="builtinToggleLabel(row)"
                    @change="setBuiltinResourceEnabled(builtinToggleKey, row.id, $event)"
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

      <PAlert v-if="query.trim() && !groups.length" :text="noMatchText" />
    </div>

    <p v-else-if="emptyText" class="text-sm text-foreground-secondary">
      {{ emptyText }}
    </p>

    <slot
      v-if="editorMounted"
      name="editor"
      :open="open"
      :set-open="setOpen"
      :editing="editing"
      :forking="forking"
    />
  </SettingsSection>
</template>
