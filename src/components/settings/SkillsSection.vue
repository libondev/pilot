<script setup lang="ts">
import type { SkillRow, SkillSourceInfo } from '../../../shared/settings/skills.js'
import { computed, ref } from 'vue'
import ITablerHandFinger from '~icons/tabler/hand-finger'
import ITablerRefresh from '~icons/tabler/refresh'
import { fileNameOf } from '../../../shared/core/file-name.js'
import { useGroupTitle } from '../../composables/settings/use-group-title.js'
import { usePathSources } from '../../composables/settings/use-path-sources.js'
import { useSectionRefresh } from '../../composables/settings/use-section-refresh.js'
import { useSettingsWorkspaces } from '../../composables/settings/use-settings-workspaces.js'
import { usePanesContext } from '../../contexts/panes.js'
import { electronApi as api } from '../../ipc/electron-api.js'
import SettingRow from './SettingRow.vue'
import SettingsSection from './SettingsSection.vue'
import SkillDownloadModal from './SkillDownloadModal.vue'

const { t, te } = useI18n()

const { entries, paths, error, run, add, remove, toggle } = usePathSources(
  'skillSources',
  (client) => client.skills.pick(),
  { trash: false },
)

const info = ref<Record<string, SkillSourceInfo>>({})
const rows = ref<SkillRow[]>([])
const query = ref('')
const downloading = ref(false)
const removing = ref('')

const workspaces = useSettingsWorkspaces()

const descriptionOf = (skill: SkillRow) => {
  const key = `chat.builtin.${skill.name}`

  return skill.readonly && te(key) ? t(key) : skill.description
}

// The build's skills ship inside the app bundle, so the switch says why it stays on
const switchHintOf = (skill: SkillRow) =>
  skill.readonly ? t('settings.skills.builtinLocked') : t('settings.skills.discoverable')

const filteredRows = computed(() => {
  const q = query.value.trim().toLowerCase()

  if (!q) {
    return rows.value
  }

  return rows.value.filter((skill) =>
    `${skill.name} ${descriptionOf(skill)} ${skill.path}`.toLowerCase().includes(q),
  )
})

// The build's own skills sit inside the app bundle, so the master switch cannot rewrite them
const writableRows = computed(() => rows.value.filter((row) => !row.readonly))

// On only when every writable skill is discoverable; a mixed list reads as off
const allDiscoverable = computed(
  () =>
    writableRows.value.length > 0 && writableRows.value.every((row) => !row.disableModelInvocation),
)

type SkillGroup = { key: string; title: string; rows: SkillRow[] }

const headingOf = useGroupTitle()

const groups = computed<SkillGroup[]>(() => {
  const builtin: SkillGroup = { key: 'builtin', title: '', rows: [] }
  const grouped = new Map<string, SkillGroup>()

  for (const row of filteredRows.value) {
    if (row.readonly) {
      builtin.rows.push(row)
      continue
    }

    const key = row.workspace?.id ?? ''
    let group = grouped.get(key)

    if (!group) {
      group = { key, title: row.workspace?.name ?? t('settings.skills.global'), rows: [] }
      grouped.set(key, group)
    }

    group.rows.push(row)
  }

  const rest = [...grouped.values()].map((group) => ({
    ...group,
    title: headingOf(group.title, group.rows.length),
  }))

  return builtin.rows.length
    ? [{ ...builtin, title: headingOf(t('settings.skills.builtin'), builtin.rows.length) }, ...rest]
    : rest
})

// A source's switch changes which files are read, so the key includes it beside the rows and workspaces.
const { loading, refresh } = useSectionRefresh(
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

    const [sourceRows, skillRows] = await Promise.all([
      api.skills.inspect(paths.value),
      api.skills.list(workspaces.value),
    ])

    info.value = Object.fromEntries(sourceRows.map((row) => [row.path, row]))
    rows.value = skillRows
  },
)

// The switch lives in the skill's frontmatter: the file owns the flag, so it holds for every agent
// that reads it.
const setDiscoverable = async (path: string, value: unknown) => {
  if (typeof value !== 'boolean' || !api) {
    return
  }

  const client = api
  const failed = await run(() => client.skills.discoverable(path, value))

  // A write that failed left the row as it was, so there is nothing to re-read
  if (!failed) {
    await refresh()
  }
}

// Writes the same flag into every skill file, so the rows below all follow it
const setAllDiscoverable = async (value: unknown) => {
  if (typeof value !== 'boolean' || !api || !writableRows.value.length) {
    return
  }

  const client = api
  const paths = writableRows.value.map((row) => row.path)
  const failed = await run(() => client.skills.discoverableAll(paths, value))

  if (!failed) {
    await refresh()
  }
}

const sourceMetaOf = (path: string) => {
  const row = info.value[path]

  if (row?.error) {
    return row.error
  }

  const count = row?.names.length ?? 0

  return count > 0 ? t('settings.skills.sourceNames', count) : t('settings.skills.none')
}

const { panel } = usePanesContext()

const reveal = (path: string) => {
  void api?.files.reveal(path)
}

const preview = (skill: SkillRow) =>
  panel.open({ kind: 'file', path: skill.path, internal: skill.readonly })
</script>

<template>
  <SettingsSection
    :title="t('settings.sections.skills.title')"
    :hint="t('settings.sections.skills.hint')"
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

      <PButton :disabled="!api" @click="downloading = true">
        {{ t('settings.skills.download.action') }}
      </PButton>

      <PButton variant="primary" :data-agent-confirm="t('settings.pickerConfirm')" @click="add">
        {{ t('settings.skills.add') }}
      </PButton>
    </template>

    <PAlert v-if="error" variant="error" :text="error" />

    <SettingRow
      class="p-0!"
      :label="t('settings.skills.discoverAll.label')"
      :description="t('settings.skills.discoverAll.hint')"
    >
      <PSwitch
        :model-value="allDiscoverable"
        :disabled="!writableRows.length"
        :aria-label="t('settings.skills.discoverAll.label')"
        @change="setAllDiscoverable"
      />
    </SettingRow>

    <PAlert v-if="!loading && !entries.length && !rows.length" :text="t('settings.skills.empty')" />

    <div v-if="entries.length || rows.length" class="flex flex-col gap-2">
      <PInputSearch
        v-model="query"
        :placeholder="t('settings.skills.search')"
        :aria-label="t('settings.skills.search')"
      />

      <PPopconfirm
        v-if="entries.length"
        trigger-selector="[data-remove-source]"
        class="w-full"
        :heading="t('settings.skills.removeTitle')"
        :description="t('settings.skills.removeDescription', { name: removing })"
        :confirm-text="t('settings.skills.removeConfirm')"
        :cancel-text="t('settings.sources.cancel')"
        confirm-variant="error"
        position="bottom-end"
        :before-confirm="() => remove(removing)"
      >
        <div class="divide-y w-full rounded-lg border bg-background-100">
          <SettingRow
            v-for="entry in entries"
            :key="entry.path"
            :label="fileNameOf(entry.path)"
            :description="sourceMetaOf(entry.path)"
          >
            <template #default>
              <PSwitch :model-value="entry.enabled" @change="toggle(entry.path, $event)" />

              <PButton
                icon-only
                size="xs"
                variant="ghost"
                :title="t('settings.skills.reveal')"
                :aria-label="t('settings.skills.reveal')"
                @click="reveal(entry.path)"
              >
                <ITablerFolderOpen />
              </PButton>

              <PButton
                icon-only
                size="xs"
                variant="ghost"
                class="text-red-900"
                data-remove-source
                :title="t('settings.skills.remove')"
                :aria-label="t('settings.skills.remove')"
                :data-agent-confirm="t('settings.skills.removeDescription', { name: entry.path })"
                @click="removing = entry.path"
              >
                <ITablerTrash />
              </PButton>
            </template>

            <template #note>
              <p class="text-xs break-all text-foreground-secondary">{{ entry.path }}</p>
            </template>
          </SettingRow>
        </div>
      </PPopconfirm>

      <div v-for="group in groups" :key="group.key" class="flex flex-col gap-2">
        <h3 class="text-xs font-medium text-foreground-secondary">{{ group.title }}</h3>

        <div class="divide-y rounded-lg border bg-background-100">
          <SettingRow
            v-for="skill in group.rows"
            :key="skill.path"
            :label="skill.name"
            :description="descriptionOf(skill)"
          >
            <template #badge>
              <PTag
                v-if="skill.disableModelInvocation"
                variant="gray-subtle"
                :title="t('settings.skills.manualOnly')"
              >
                <ITablerHandFinger />
              </PTag>
            </template>

            <template #default>
              <PSwitch
                :model-value="!skill.disableModelInvocation"
                :disabled="skill.readonly"
                :title="switchHintOf(skill)"
                :aria-label="switchHintOf(skill)"
                @change="setDiscoverable(skill.path, $event)"
              />

              <PButton
                v-if="!skill.readonly"
                icon-only
                size="xs"
                variant="ghost"
                :title="t('settings.skills.reveal')"
                :aria-label="t('settings.skills.reveal')"
                @click="reveal(skill.path)"
              >
                <ITablerFolderOpen />
              </PButton>

              <PButton
                icon-only
                size="xs"
                variant="ghost"
                :title="t('settings.preview')"
                :aria-label="t('settings.preview')"
                @click="preview(skill)"
              >
                <ITablerEye />
              </PButton>
            </template>

            <template #note>
              <p v-if="!skill.readonly" class="text-xs break-all text-foreground-secondary">
                {{ skill.path }}
              </p>
              <p v-if="skill.shadowedBy" class="text-xs text-foreground-secondary">
                {{ t('settings.skills.shadowedBy') }}
              </p>
            </template>
          </SettingRow>
        </div>
      </div>

      <PAlert v-if="!filteredRows.length" :text="t('settings.skills.noMatch')" />
    </div>
  </SettingsSection>

  <SkillDownloadModal v-model="downloading" @installed="refresh" />
</template>
