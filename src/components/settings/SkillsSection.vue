<script setup lang="ts">
import type { SkillRow } from '../../../shared/settings/skills.js'
import { computed, shallowRef } from 'vue'
import ITablerHandFinger from '~icons/tabler/hand-finger'
import ITablerRefresh from '~icons/tabler/refresh'
import { useActionError } from '../../composables/settings/use-action-error.js'
import { useGroupTitle } from '../../composables/settings/use-group-title.js'
import { usePathSources } from '../../composables/settings/use-path-sources.js'
import { useSectionRefresh } from '../../composables/settings/use-section-refresh.js'
import { useSettingsWorkspaces } from '../../composables/settings/use-settings-workspaces.js'
import { usePanesContext } from '../../contexts/panes.js'
import { electronApi as api } from '../../ipc/electron-api.js'
import RemoveButton from './RemoveButton.vue'
import RemoveConfirm from './RemoveConfirm.vue'
import SettingRow from './SettingRow.vue'
import SettingsSection from './SettingsSection.vue'
import SkillDownloadModal from './SkillDownloadModal.vue'

const { t, te } = useI18n()

const { error, run } = useActionError()

// Each added entry is one skill's own folder, so the list stays the skills themselves: there is no
// folder of skills to keep as a second thing to maintain.
const { entries, add, unlist, refused } = usePathSources(
  'skillSources',
  (client) =>
    client.skills.pick().then((answer) => ({ paths: answer.picked, refused: answer.refused })),
  { trash: false, run },
)

const refusedNames = computed(() =>
  refused.value.map((path) => path.split(/[\\/]/).pop()).join(', '),
)

const rows = shallowRef<SkillRow[]>([])
const query = shallowRef('')
const downloading = shallowRef(false)
const removingSkill = shallowRef<SkillRow | null>(null)

const workspaces = useSettingsWorkspaces()

// An added folder whose skill the app did not list: the folder is gone, or holds no SKILL.md
const orphanFolders = computed(() => {
  const listed = new Set(rows.value.map((row) => row.added).filter(Boolean))

  return entries.value.filter((entry) => !listed.has(entry.path))
})

const descriptionOf = (skill: SkillRow) => {
  const key = `chat.builtin.${skill.name}`

  return skill.readonly && te(key) ? t(key) : skill.description
}

// The build's skills ship inside the app bundle, so the switch says why it stays on
const switchHintOf = (skill: SkillRow) =>
  skill.readonly ? t('settings.skills.builtinLocked') : t('settings.skills.discoverable')

const term = computed(() => query.value.trim().toLowerCase())

const filteredRows = computed(() =>
  term.value
    ? rows.value.filter((skill) =>
        `${skill.name} ${descriptionOf(skill)} ${skill.path} ${skill.added ?? ''}`
          .toLowerCase()
          .includes(term.value),
      )
    : rows.value,
)

const orphanMatches = computed(() =>
  term.value
    ? orphanFolders.value.filter((entry) => entry.path.toLowerCase().includes(term.value))
    : orphanFolders.value,
)

const noMatch = computed(
  () => Boolean(term.value) && !orphanMatches.value.length && !filteredRows.value.length,
)

// The build's own skills sit inside the app bundle, so the master switch cannot rewrite them
const writableRows = computed(() => rows.value.filter((row) => !row.readonly))

// On only when every writable skill is discoverable; a mixed list reads as off
const allDiscoverable = computed(
  () =>
    writableRows.value.length > 0 && writableRows.value.every((row) => !row.disableModelInvocation),
)

type SkillGroup = { key: string; title: string; rows: SkillRow[] }

const headingOf = useGroupTitle()

// Built-in, then global, then each workspace by name: the order reads from the bundle outwards.
// An added skill is a skill like any other, so it sits in the group it belongs to.
const groups = computed<SkillGroup[]>(() => {
  const builtin: SkillRow[] = []
  const global: SkillRow[] = []
  const byWorkspace = new Map<string, { name: string; rows: SkillRow[] }>()

  for (const row of filteredRows.value) {
    if (row.readonly) {
      builtin.push(row)
      continue
    }

    if (row.workspace) {
      const group = byWorkspace.get(row.workspace.id) ?? { name: row.workspace.name, rows: [] }

      group.rows.push(row)
      byWorkspace.set(row.workspace.id, group)
      continue
    }

    global.push(row)
  }

  const ordered: SkillGroup[] = [
    { key: 'builtin', title: t('settings.skills.builtin'), rows: builtin },
    { key: 'global', title: t('settings.skills.global'), rows: global },
    ...[...byWorkspace.entries()]
      .sort(([, a], [, b]) => a.name.localeCompare(b.name))
      .map(([id, group]) => ({ key: id, title: group.name, rows: group.rows })),
  ]

  return ordered
    .filter((group) => group.rows.length > 0)
    .map((group) => ({ ...group, title: headingOf(group.title, group.rows.length) }))
})

// A folder's switch changes which files are read, so the key includes it beside the rows.
const { loading, refresh } = useSectionRefresh(
  run,
  () => [
    entries.value.map((entry) => `${entry.path}:${entry.enabled}`),
    workspaces.value.map((entry) => `${entry.id}:${entry.roots.join(',')}`),
  ],
  async () => {
    if (!api) {
      return
    }

    rows.value = await api.skills.list(workspaces.value)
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

const { panel } = usePanesContext()

const confirmRemoveSkill = async () => {
  const skill = removingSkill.value

  if (!skill || !api) {
    return
  }

  const client = api
  const failed = await run(() => client.skills.delete(skill.path, workspaces.value))

  if (failed) {
    return
  }

  // An added folder is the skill, so the row that referred to it goes with the file
  if (skill.added) {
    await unlist(skill.added)
  }

  await refresh()
}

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

    <template #search>
      <PInputSearch
        v-model="query"
        :placeholder="t('settings.skills.search')"
        :aria-label="t('settings.skills.search')"
      />
    </template>

    <PAlert v-if="error" variant="error" :text="error" />

    <PAlert
      v-if="refused.length"
      variant="warning"
      :text="t('settings.skills.refused', { names: refusedNames })"
    />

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
      <RemoveConfirm
        v-if="groups.length"
        trigger="[data-remove-skill]"
        :heading="t('settings.skills.deleteTitle')"
        :description="t('settings.skills.deleteDescription', { name: removingSkill?.name ?? '' })"
        :confirm-text="t('settings.skills.deleteConfirm')"
        :cancel-text="t('settings.skills.deleteCancel')"
        @confirm="confirmRemoveSkill"
      >
        <div class="flex flex-col gap-4 w-full">
          <div v-for="group in groups" :key="group.key" class="flex flex-col gap-1">
            <h3 class="text-xs text-foreground-secondary">{{ group.title }}</h3>

            <div class="divide-y rounded-lg border bg-background-100">
              <SettingRow
                v-for="skill in group.rows"
                :key="skill.path"
                :label="skill.name"
                :description="descriptionOf(skill)"
              >
                <template #badge>
                  <PTag v-if="skill.added" variant="gray-subtle" :title="skill.added">
                    {{ t('settings.skills.added') }}
                  </PTag>

                  <PTag
                    v-if="skill.disableModelInvocation"
                    variant="gray-subtle"
                    :title="t('settings.skills.manualOnly')"
                  >
                    <ITablerHandFinger />
                  </PTag>
                </template>

                <template #default>
                  <PButton
                    v-if="skill.added"
                    size="xs"
                    variant="ghost"
                    :title="t('settings.skills.referenceHint')"
                    :data-agent-confirm="t('settings.skills.referenceHint')"
                    @click="skill.added && unlist(skill.added)"
                  >
                    {{ t('settings.skills.remove') }}
                  </PButton>

                  <RemoveButton
                    v-if="!skill.readonly"
                    data-remove-skill
                    :label="t('settings.skills.delete')"
                    :confirm="t('settings.skills.deleteDescription', { name: skill.name })"
                    @click="removingSkill = skill"
                  />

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

                  <PSwitch
                    :model-value="!skill.disableModelInvocation"
                    :disabled="skill.readonly"
                    :title="switchHintOf(skill)"
                    :aria-label="switchHintOf(skill)"
                    @change="setDiscoverable(skill.path, $event)"
                  />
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
        </div>
      </RemoveConfirm>

      <div v-if="orphanMatches.length" class="flex flex-col gap-1">
        <h3 class="text-xs text-foreground-secondary">{{ t('settings.skills.unreadable') }}</h3>

        <div class="divide-y rounded-lg border bg-background-100">
          <SettingRow
            v-for="entry in orphanMatches"
            :key="entry.path"
            :label="entry.path.split(/[\\/]/).pop() ?? entry.path"
            :description="t('settings.skills.none')"
          >
            <template #default>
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

              <PButton size="xs" variant="ghost" @click="unlist(entry.path)">
                {{ t('settings.skills.remove') }}
              </PButton>
            </template>

            <template #note>
              <p class="text-xs break-all text-foreground-secondary">{{ entry.path }}</p>
            </template>
          </SettingRow>
        </div>
      </div>

      <PAlert v-if="noMatch" :text="t('settings.skills.noMatch')" />
    </div>
  </SettingsSection>

  <SkillDownloadModal v-model="downloading" @installed="refresh" />
</template>
