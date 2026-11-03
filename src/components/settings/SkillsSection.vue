<script setup lang="ts">
import type { SkillRow, SkillSourceInfo } from '../../../shared/settings/skills.js'
import type { SettingsWorkspace } from '../../../shared/settings/workspaces.js'
import { computed, onMounted, ref, watch } from 'vue'
import ITablerHandFinger from '~icons/tabler/hand-finger'
import ITablerRefresh from '~icons/tabler/refresh'
import { containers } from '../../composables/chat/state.js'
import { usePathSources } from '../../composables/settings/use-path-sources.js'
import { electronApi as api } from '../../ipc/electron-api.js'
import SettingRow from './SettingRow.vue'
import SettingsSection from './SettingsSection.vue'

/**
 * Three layers: the sources the user imported (with their switches), then every skill the prompt can
 * hold, grouped by who sees it — first the ones every workspace reads, then one group per saved
 * workspace, since a workspace's `.agents/skills` only reaches that workspace.
 */

const { t } = useI18n()

const { entries, paths, error, run, add, remove, toggle } = usePathSources(
  'skillSources',
  (client) => client.skills.pick(),
)

const info = ref<Record<string, SkillSourceInfo>>({})
const rows = ref<SkillRow[]>([])
const query = ref('')

/**
 * Every saved workspace, not just the open one: a folder or a `.code-workspace` contributes each of
 * its roots, and the default container has no skills of its own to show.
 */
const workspaces = computed<SettingsWorkspace[]>(() =>
  containers.value
    .filter((entry) => entry.kind !== 'default' && entry.roots.length > 0)
    // Spread: container roots come out of reactive state, and the IPC clone rejects proxies
    .map((entry) => ({
      id: entry.id,
      name: entry.name,
      roots: [...entry.roots].map((root) => root.path),
    })),
)

const filteredRows = computed(() => {
  const q = query.value.trim().toLowerCase()

  if (!q) {
    return rows.value
  }

  return rows.value.filter((skill) =>
    `${skill.name} ${skill.description} ${skill.path}`.toLowerCase().includes(q),
  )
})

type SkillGroup = { key: string; title: string; rows: SkillRow[] }

const headingOf = (title: string, count: number) =>
  count > 1 ? t('settings.groupTitle', { title, count }) : title

/**
 * Rows arrive in the order they are shown — everything every workspace sees first, then one block per
 * workspace — so grouping only has to keep that order.
 */
const groups = computed<SkillGroup[]>(() => {
  const grouped = new Map<string, SkillGroup>()

  for (const row of filteredRows.value) {
    const key = row.workspace?.id ?? ''
    let group = grouped.get(key)

    if (!group) {
      group = { key, title: row.workspace?.name ?? t('settings.skills.global'), rows: [] }
      grouped.set(key, group)
    }

    group.rows.push(row)
  }

  return [...grouped.values()].map((group) => ({
    ...group,
    title: headingOf(group.title, group.rows.length),
  }))
})

const refresh = () =>
  run(async () => {
    if (!api) {
      return
    }

    const [sourceRows, skillRows] = await Promise.all([
      api.skills.inspect(paths.value),
      api.skills.list(workspaces.value),
    ])

    info.value = Object.fromEntries(sourceRows.map((row) => [row.path, row]))
    rows.value = skillRows
  })

onMounted(refresh)
// Adding or removing a source changes what has to be loaded; a switch does too, since it changes
// which sources are enabled
watch(() => paths.value.join('\n'), refresh)
watch(() => entries.value.map((entry) => `${entry.path}:${entry.enabled}`).join('\n'), refresh)
// A saved workspace is another set of `.agents/skills` to read
watch(
  () => workspaces.value.map((entry) => `${entry.id}:${entry.roots.join(',')}`).join('\n'),
  refresh,
)

/**
 * Writes the switch into the skill's frontmatter — the file owns the flag, so it stays true for
 * every agent that reads it, not just this app.
 */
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

const nameOf = (path: string) => path.split(/[\\/]/).pop() ?? path

const sourceMetaOf = (path: string) => {
  const row = info.value[path]

  if (row?.error) {
    return row.error
  }

  const count = row?.names.length ?? 0

  return count > 0 ? t('settings.skills.sourceNames', count) : t('settings.skills.none')
}

const reveal = (path: string) => {
  void api?.skills.reveal(path)
}
</script>

<template>
  <SettingsSection
    :title="t('settings.sections.skills.title')"
    :description="t('settings.sections.skills.description')"
  >
    <template #actions>
      <PButton
        icon
        :title="t('settings.refresh')"
        :aria-label="t('settings.refresh')"
        @click="refresh"
      >
        <ITablerRefresh />
      </PButton>

      <PButton variant="primary" @click="add">
        {{ t('settings.skills.add') }}
      </PButton>
    </template>

    <p class="text-xs text-foreground-secondary">
      {{ t('settings.skills.hint') }}
    </p>

    <PNote v-if="error" variant="error" :text="error" />

    <div v-if="entries.length" class="divide-y rounded-lg border bg-background-100">
      <SettingRow
        v-for="entry in entries"
        :key="entry.path"
        :label="nameOf(entry.path)"
        :description="sourceMetaOf(entry.path)"
      >
        <template #default>
          <PToggle :model-value="entry.enabled" @change="toggle(entry.path, $event)" />

          <PButton
            icon
            size="xs"
            variant="ghost"
            :title="t('settings.skills.reveal')"
            :aria-label="t('settings.skills.reveal')"
            @click="reveal(entry.path)"
          >
            <ITablerFolderOpen />
          </PButton>

          <PButton
            icon
            size="xs"
            variant="ghost"
            class="text-red-900"
            :title="t('settings.skills.remove')"
            :aria-label="t('settings.skills.remove')"
            @click="remove(entry.path)"
          >
            <ITablerTrash />
          </PButton>
        </template>

        <template #note>
          <p class="text-xs break-all text-foreground-secondary">{{ entry.path }}</p>
        </template>
      </SettingRow>
    </div>

    <PNote v-if="!entries.length && !rows.length" :text="t('settings.skills.empty')" />

    <div v-if="rows.length" class="flex flex-col gap-2">
      <PSearchInput
        v-model="query"
        :placeholder="t('settings.skills.search')"
        :aria-label="t('settings.skills.search')"
      />

      <div v-for="group in groups" :key="group.key" class="flex flex-col gap-2">
        <h3 class="text-xs font-medium text-foreground-secondary">{{ group.title }}</h3>

        <div class="divide-y rounded-lg border bg-background-100">
          <SettingRow
            v-for="skill in group.rows"
            :key="skill.path"
            :label="skill.name"
            :description="skill.description"
          >
            <template #badge>
              <PBadge
                v-if="skill.disableModelInvocation"
                variant="gray-subtle"
                :title="t('settings.skills.manualOnly')"
              >
                <ITablerHandFinger />
              </PBadge>
            </template>

            <template #default>
              <PToggle
                :model-value="!skill.disableModelInvocation"
                :disabled="skill.readonly"
                :title="t('settings.skills.discoverable')"
                :aria-label="t('settings.skills.discoverable')"
                @change="setDiscoverable(skill.path, $event)"
              />

              <PButton
                icon
                size="xs"
                variant="ghost"
                :title="t('settings.skills.reveal')"
                :aria-label="t('settings.skills.reveal')"
                @click="reveal(skill.path)"
              >
                <ITablerFolderOpen />
              </PButton>
            </template>

            <template #note>
              <p class="text-xs break-all text-foreground-secondary">{{ skill.path }}</p>
            </template>
          </SettingRow>
        </div>
      </div>

      <PNote v-if="!filteredRows.length" :text="t('settings.skills.noMatch')" />
    </div>
  </SettingsSection>
</template>
