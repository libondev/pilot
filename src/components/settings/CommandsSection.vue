<script setup lang="ts">
import type { CommandRow, CommandSourceInfo } from '../../../shared/commands/commands.js'
import { computed, shallowRef } from 'vue'
import ITablerRefresh from '~icons/tabler/refresh'
import { bestFuzzyScore } from '../../../shared/chat/fuzzy.js'
import { fileNameOf } from '../../../shared/core/file-name.js'
import { appActions } from '../../actions/index.js'
import { isActionEnabled } from '../../composables/chat/builtin-actions.js'
import { isBuiltinEnabled } from '../../composables/chat/builtin-commands.js'
import { useActionError } from '../../composables/settings/use-action-error.js'
import { useGroupTitle } from '../../composables/settings/use-group-title.js'
import { usePathSources } from '../../composables/settings/use-path-sources.js'
import { useSectionRefresh } from '../../composables/settings/use-section-refresh.js'
import { useSettingsWorkspaces } from '../../composables/settings/use-settings-workspaces.js'
import { appSettings, setSetting } from '../../composables/use-app-settings.js'
import { electronApi as api } from '../../ipc/electron-api.js'
import RemoveButton from './RemoveButton.vue'
import RemoveConfirm from './RemoveConfirm.vue'
import SettingRow from './SettingRow.vue'
import SettingsSection from './SettingsSection.vue'

// Two layers: the folders the user added each with its switch, then every command the composer
// offers, grouped by who gets it.

const { t, te } = useI18n()

const actionNames = new Set(appActions.map((action) => action.name))

const { error, run } = useActionError()

const { entries, paths, add, remove, toggle } = usePathSources(
  'commandSources',
  (client) => client.commands.pick().then((paths) => ({ paths })),
  { run },
)

const info = shallowRef<Record<string, CommandSourceInfo>>({})
const rows = shallowRef<CommandRow[]>([])
const query = shallowRef('')
const removing = shallowRef('')

const workspaces = useSettingsWorkspaces()

const builtinRows = computed(() => rows.value.filter((row) => row.source === 'builtin'))
const listedRows = computed(() => rows.value.filter((row) => row.source !== 'builtin'))

/** A built-in keeps its translated copy; anything else shows the file's own description. */
const descriptionOf = (command: CommandRow) => {
  const key = `chat.builtin.${command.name}`
  const text = te(key) ? t(key) : command.description

  // A workspace command cannot win the name back while the action exists; say so instead of
  // listing two entries that look equivalent.
  return actionNames.has(command.name) ? `${text} · ${t('settings.commands.shadowed')}` : text
}

/** Actions are code, so their copy comes from the catalog rather than a file. */
const actionDescription = (name: string) => {
  const key = `chat.action.${name}`

  return te(key) ? t(key) : ''
}

const term = computed(() => query.value.trim())

function filterByScore<T>(items: readonly T[], fieldsOf: (item: T) => readonly string[]) {
  if (!term.value) {
    return items
  }

  return items
    .flatMap((item) => {
      const score = bestFuzzyScore(term.value, fieldsOf(item))

      return score ? [{ item, score }] : []
    })
    .sort((left, right) => right.score - left.score)
    .map((entry) => entry.item)
}

const actionMatches = computed(() =>
  filterByScore(appActions, (action) => [action.name, actionDescription(action.name)]),
)

// One box filters the whole page; a source matches through the names it holds rather than its path.
const builtinMatches = computed(() =>
  filterByScore(builtinRows.value, (row) => [row.name, descriptionOf(row)]),
)

const entryMatches = computed(() =>
  filterByScore(entries.value, (entry) => [entry.path, ...(info.value[entry.path]?.names ?? [])]),
)

const filteredRows = computed(() =>
  filterByScore(listedRows.value, (row) => [row.name, row.description, row.path]),
)

type CommandGroup = { key: string; title: string; rows: CommandRow[] }

const headingOf = useGroupTitle()

const groups = computed<CommandGroup[]>(() => {
  const grouped = new Map<string, CommandGroup>()

  for (const row of filteredRows.value) {
    const key = row.workspace?.id ?? ''
    let group = grouped.get(key)

    if (!group) {
      group = { key, title: row.workspace?.name ?? t('settings.commands.shared'), rows: [] }
      grouped.set(key, group)
    }

    group.rows.push(row)
  }

  return [...grouped.values()].map((group) => ({
    ...group,
    title: headingOf(group.title, group.rows.length),
  }))
})

const noMatch = computed(
  () =>
    Boolean(term.value) &&
    !actionMatches.value.length &&
    !builtinMatches.value.length &&
    !entryMatches.value.length &&
    !filteredRows.value.length,
)

// A source's switch changes which files are read, so the key includes it beside the rows and workspaces.
const { refresh } = useSectionRefresh(
  run,
  () => [
    paths.value,
    entries.value.map((entry) => `${entry.path}:${entry.enabled}`),
    workspaces.value.map((entry) => `${entry.id}:${entry.roots.join(',')}`),
  ],
  async () => {
    if (!api) {
      return
    }

    const [sourceRows, templateRows] = await Promise.all([
      api.commands.inspect(paths.value),
      api.commands.all(workspaces.value),
    ])

    info.value = Object.fromEntries(sourceRows.map((row) => [row.path, row]))
    rows.value = templateRows
  },
)

/** Only switched-off built-ins are written, so one added later is available by default. */
const toggleBuiltin = (name: string, value: unknown) => {
  if (typeof value !== 'boolean') {
    return
  }

  const next = { ...appSettings.value.commandToggles }

  if (value) {
    delete next[name]
  } else {
    next[name] = false
  }

  void setSetting('commandToggles', next)
}

/** Only switched-off actions are written, so one added later is available by default. */
const toggleAction = (name: string, value: unknown) => {
  if (typeof value !== 'boolean') {
    return
  }

  const next = { ...appSettings.value.actionToggles }

  if (value) {
    delete next[name]
  } else {
    next[name] = false
  }

  void setSetting('actionToggles', next)
}

const sourceMetaOf = (path: string) => {
  const row = info.value[path]

  if (row?.error) {
    return row.error
  }

  const count = row?.names.length ?? 0

  return count > 0 ? t('settings.commands.sourceNames', count) : t('settings.commands.none')
}

const reveal = (path: string) => {
  void api?.files.reveal(path)
}
</script>

<template>
  <SettingsSection
    :title="t('settings.sections.commands.title')"
    :hint="t('settings.sections.commands.hint')"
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

      <PButton variant="primary" :data-agent-confirm="t('settings.pickerConfirm')" @click="add">
        {{ t('settings.commands.add') }}
      </PButton>
    </template>

    <template #search>
      <PInputSearch
        v-model="query"
        :placeholder="t('settings.commands.search')"
        :aria-label="t('settings.commands.search')"
      />
    </template>

    <PAlert v-if="error" variant="error" :text="error" />

    <div v-if="actionMatches.length" class="flex flex-col gap-1">
      <p class="text-xs text-foreground-secondary">{{ t('settings.commands.actions') }}</p>

      <div class="divide-y rounded-lg border bg-background-100">
        <SettingRow
          v-for="action in actionMatches"
          :key="action.name"
          :label="`/${action.name}`"
          :description="actionDescription(action.name)"
          :label-class="
            isActionEnabled(action.name) ? '' : 'line-through text-foreground-secondary'
          "
        >
          <template #default>
            <PSwitch
              :model-value="isActionEnabled(action.name)"
              @change="toggleAction(action.name, $event)"
            />
          </template>
        </SettingRow>
      </div>
    </div>

    <div v-if="builtinMatches.length" class="flex flex-col gap-1">
      <p class="text-xs text-foreground-secondary">{{ t('settings.commands.builtin') }}</p>

      <div class="divide-y rounded-lg border bg-background-100">
        <SettingRow
          v-for="command in builtinMatches"
          :key="command.name"
          :label="`/${command.name}`"
          :description="descriptionOf(command)"
          :label-class="
            isBuiltinEnabled(command.name) ? '' : 'line-through text-foreground-secondary'
          "
        >
          <template #default>
            <PSwitch
              :model-value="isBuiltinEnabled(command.name)"
              @change="toggleBuiltin(command.name, $event)"
            />
          </template>
        </SettingRow>
      </div>
    </div>

    <div v-if="entryMatches.length" class="flex flex-col gap-1">
      <p class="text-xs text-foreground-secondary">{{ t('settings.commands.imported') }}</p>

      <RemoveConfirm
        trigger="[data-remove-source]"
        :heading="t('settings.sources.removeTitle')"
        :description="t('settings.sources.removeDescription', { name: removing })"
        :confirm-text="t('settings.sources.removeConfirm')"
        :cancel-text="t('settings.sources.cancel')"
        :before-confirm="() => remove(removing)"
      >
        <div class="divide-y w-full rounded-lg border bg-background-100">
          <SettingRow
            v-for="entry in entryMatches"
            :key="entry.path"
            :label="fileNameOf(entry.path)"
            :label-class="entry.enabled ? '' : 'line-through text-foreground-secondary'"
            :description="sourceMetaOf(entry.path)"
          >
            <template #default>
              <PSwitch :model-value="entry.enabled" @change="toggle(entry.path, $event)" />

              <PButton
                icon-only
                size="xs"
                variant="ghost"
                :title="t('settings.commands.reveal')"
                :aria-label="t('settings.commands.reveal')"
                @click="reveal(entry.path)"
              >
                <ITablerFolderOpen />
              </PButton>

              <RemoveButton
                data-remove-source
                :label="t('settings.commands.remove')"
                :confirm="t('settings.sources.removeDescription', { name: entry.path })"
                @click="removing = entry.path"
              />
            </template>

            <template #note>
              <p class="text-xs break-all text-foreground-secondary">{{ entry.path }}</p>
            </template>
          </SettingRow>
        </div>
      </RemoveConfirm>
    </div>

    <div v-if="filteredRows.length" class="flex flex-col gap-4">
      <div v-for="group in groups" :key="group.key" class="flex flex-col gap-1">
        <p class="text-xs text-foreground-secondary">{{ group.title }}</p>

        <div class="divide-y rounded-lg border bg-background-100">
          <SettingRow
            v-for="row in group.rows"
            :key="row.path"
            :label="`/${row.name}`"
            :description="row.description"
          >
            <template #badge>
              <PTag variant="gray-subtle">{{ t(`chat.scope.${row.source}`) }}</PTag>
            </template>

            <template #default>
              <PButton
                icon-only
                size="xs"
                variant="ghost"
                :title="t('settings.commands.reveal')"
                :aria-label="t('settings.commands.reveal')"
                @click="reveal(row.path)"
              >
                <ITablerFolderOpen />
              </PButton>
            </template>

            <template #note>
              <p class="text-xs break-all text-foreground-secondary">{{ row.path }}</p>
            </template>
          </SettingRow>
        </div>
      </div>
    </div>

    <PAlert v-if="noMatch" :text="t('settings.commands.noMatch')" />
  </SettingsSection>
</template>
