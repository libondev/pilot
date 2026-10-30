<script setup lang="ts">
import type {
  SkillRow,
  SkillSourceEntry,
  SkillSourceInfo,
} from '../../../shared/settings/skills.js'
import { computed, onMounted, ref, watch } from 'vue'
import { containers, lastChat } from '../../composables/chat/state.js'
import { appSettings, setSetting } from '../../composables/use-app-settings.js'
import { errorText } from '../../i18n/errors.js'
import { electronApi as api } from '../../ipc/electron-api.js'
import SettingRow from './SettingRow.vue'
import SettingsSection from './SettingsSection.vue'

/**
 * Two layers: the sources the user imported (with their switches), and below them every skill the
 * prompt holds — imported and auto-discovered alike — one row each with name, description and path.
 */

const { t } = useI18n()

const entries = computed(() => appSettings.value.skillSources)
const info = ref<Record<string, SkillSourceInfo>>({})
const rows = ref<SkillRow[]>([])
const query = ref('')
const error = ref('')

const paths = computed(() => entries.value.map((entry) => entry.path))

/** The workspace the skill list reflects: the open conversation's, else the first with roots. */
const rootPaths = computed(() => {
  const id = lastChat.value?.containerId
  const container =
    containers.value.find((entry) => entry.id === id) ??
    containers.value.find((entry) => entry.kind !== 'default' && entry.roots.length > 0)

  // Spread: container roots come out of reactive state, and the IPC clone rejects proxies
  return container ? [...container.roots].map((root) => root.path) : []
})

const filteredRows = computed(() => {
  const q = query.value.trim().toLowerCase()

  if (!q) {
    return rows.value
  }

  return rows.value.filter((skill) =>
    `${skill.name} ${skill.description} ${skill.path}`.toLowerCase().includes(q),
  )
})

const refresh = async () => {
  if (!api) {
    return
  }

  try {
    const [sourceRows, skillRows] = await Promise.all([
      api.skills.inspect(paths.value),
      api.skills.list(rootPaths.value),
    ])

    info.value = Object.fromEntries(sourceRows.map((row) => [row.path, row]))
    rows.value = skillRows
  } catch (cause) {
    error.value = errorText(cause)
  }
}

onMounted(refresh)
// Adding or removing a source changes what has to be loaded; a switch does too, since it changes
// which sources are enabled
watch(() => paths.value.join('\n'), refresh)
watch(() => entries.value.map((entry) => `${entry.path}:${entry.enabled}`).join('\n'), refresh)
watch(rootPaths, refresh)

/** Copied field by field: an array held in reactive state carries proxies the IPC clone rejects. */
const plain = (list: readonly SkillSourceEntry[]) =>
  list.map((entry) => ({ path: entry.path, enabled: entry.enabled }))

const add = async () => {
  if (!api) {
    return
  }

  try {
    const picked = await api.skills.pick()
    const known = new Set(paths.value)
    const added = picked.filter((path) => !known.has(path))

    if (added.length) {
      await setSetting('skillSources', [
        ...plain(entries.value),
        ...added.map((path) => ({ path, enabled: true })),
      ])
    }
  } catch (cause) {
    error.value = errorText(cause)
  }
}

const remove = (path: string) =>
  void setSetting('skillSources', plain(entries.value.filter((entry) => entry.path !== path)))

const toggle = (path: string, value: unknown) => {
  if (typeof value !== 'boolean') {
    return
  }

  void setSetting(
    'skillSources',
    plain(
      entries.value.map((entry) => (entry.path === path ? { ...entry, enabled: value } : entry)),
    ),
  )
}

const nameOf = (entry: SkillSourceEntry) => entry.path.split(/[\\/]/).pop() ?? entry.path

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
        :label="nameOf(entry)"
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

    <div v-if="rows.length" class="flex flex-col gap-2">
      <PSearchInput
        v-model="query"
        :placeholder="t('settings.skills.search')"
        :aria-label="t('settings.skills.search')"
      />

      <div class="divide-y rounded-lg border bg-background-100">
        <SettingRow
          v-for="skill in filteredRows"
          :key="skill.path"
          :label="skill.name"
          :description="skill.description"
        >
          <template #badge>
            <PBadge
              v-if="skill.disableModelInvocation"
              variant="gray-subtle"
              :title="t('settings.skills.manual')"
            >
              <ITablerHandClick />
            </PBadge>
          </template>
          <template #default>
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

        <PNote v-if="!filteredRows.length" :text="t('settings.skills.noMatch')" />
      </div>
    </div>
  </SettingsSection>
</template>
