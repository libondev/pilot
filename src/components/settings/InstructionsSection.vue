<script setup lang="ts">
import type {
  DiscoveredInstructionFile,
  InstructionFileEntry,
  InstructionFileInfo,
} from '../../../shared/settings/instructions.js'
import { computed, onMounted, ref, watch } from 'vue'
import { containers, lastChat } from '../../composables/chat/state.js'
import { appSettings, setSetting } from '../../composables/use-app-settings.js'
import { errorText } from '../../i18n/errors.js'
import { electronApi as api } from '../../ipc/electron-api.js'
import SettingsSection from './SettingsSection.vue'

/**
 * The user's own instruction files. The files a workspace chain discovers on its own are listed
 * read-only below: they belong to the workspace a conversation is filed under, while this page is
 * one page for the whole app, and they apply without being added.
 */

const { t, n } = useI18n()

const entries = computed(() => appSettings.value.instructionFiles)
const info = ref<Record<string, InstructionFileInfo>>({})
const error = ref('')

const paths = computed(() => entries.value.map((entry) => entry.path))

/** The workspace the discovered list reflects: the open conversation's, else the first with roots. */
const rootPaths = computed(() => {
  const id = lastChat.value?.containerId
  const container =
    containers.value.find((entry) => entry.id === id) ??
    containers.value.find((entry) => entry.kind !== 'default' && entry.roots.length > 0)

  // Spread: container roots come out of reactive state, and the IPC clone rejects proxies
  return container ? [...container.roots].map((root) => root.path) : []
})

const discovered = ref<DiscoveredInstructionFile[]>([])

const refresh = async () => {
  if (!api) {
    return
  }

  try {
    const chain = await api.instructions.discovered(rootPaths.value)

    discovered.value = chain

    // One call for both lists: the discovered rows need the same size and token estimate
    const measured = await api.instructions.inspect([
      ...paths.value,
      ...chain.map((file) => file.path),
    ])

    info.value = Object.fromEntries(measured.map((row) => [row.path, row]))
  } catch (cause) {
    error.value = errorText(cause)
  }
}

onMounted(refresh)
// Adding or removing a row changes what has to be measured; a switch does not
watch(() => paths.value.join('\n'), refresh)
watch(rootPaths, refresh)

/** Copied field by field: an array held in reactive state carries proxies the IPC clone rejects. */
const plain = (list: readonly InstructionFileEntry[]) =>
  list.map((entry) => ({ path: entry.path, enabled: entry.enabled }))

const add = async () => {
  if (!api) {
    return
  }

  try {
    const picked = await api.instructions.pick()
    const known = new Set(paths.value)
    const added = picked.filter((path) => !known.has(path))

    if (added.length) {
      await setSetting('instructionFiles', [
        ...plain(entries.value),
        ...added.map((path) => ({ path, enabled: true })),
      ])
    }
  } catch (cause) {
    error.value = errorText(cause)
  }
}

const remove = (path: string) =>
  void setSetting('instructionFiles', plain(entries.value.filter((entry) => entry.path !== path)))

const toggle = (path: string, value: unknown) => {
  if (typeof value !== 'boolean') {
    return
  }

  void setSetting(
    'instructionFiles',
    plain(
      entries.value.map((entry) => (entry.path === path ? { ...entry, enabled: value } : entry)),
    ),
  )
}

const nameOf = (entry: InstructionFileEntry) =>
  info.value[entry.path]?.name ?? entry.path.split(/[\\/]/).pop() ?? entry.path

const metaOf = (path: string) => {
  const row = info.value[path]

  if (!row) {
    return '0 B · ≈ 0 tokens'
  }

  const size = row.bytes < 1024 ? `${row.bytes} B` : `${(row.bytes / 1024).toFixed(1)} KB`
  const tokens = t('settings.instructions.tokens', { count: n(row.tokens, 'tokens') }, row.tokens)

  return [size, tokens].filter(Boolean).join(' · ')
}

/** The line a row leads with: where the file sits in the injection order, disabled files excepted. */
const priorityLine = (entry: InstructionFileEntry) => {
  const rank = priorityOf(entry)

  return rank === null
    ? t('settings.instructions.disabled')
    : t('settings.instructions.injection', { n: rank })
}

const reveal = (path: string) => void api?.instructions.reveal(path)

/** Injection rank among the user's enabled files; a disabled row injects nothing and gets none. */
const priorityOf = (entry: InstructionFileEntry): number | null => {
  let rank = 0

  for (const item of entries.value) {
    if (item.enabled) {
      rank += 1
    }

    if (item.path === entry.path) {
      return item.enabled ? rank : null
    }
  }

  return null
}

/** Discovered files inject after the user's list, so their numbers continue from here. */
const discoveredBase = computed(() => entries.value.filter((entry) => entry.enabled).length)
</script>

<template>
  <SettingsSection
    :title="t('settings.sections.instructions.title')"
    :description="t('settings.sections.instructions.description')"
  >
    <template #actions>
      <PButton variant="primary" @click="add">
        {{ t('settings.instructions.add') }}
      </PButton>
    </template>

    <p class="text-xs text-foreground-secondary">
      {{ t('settings.instructions.workspaceHint') }}
    </p>

    <PNote v-if="error" variant="error" :text="error" />

    <!-- A workspace with its own discovered files is not empty: the card below carries it -->
    <PNote v-if="!entries.length && !discovered.length" :text="t('settings.instructions.empty')" />

    <!-- One connected card for both lists: user files first, then the workspace chain, in injection order -->
    <div v-else class="divide-y w-full rounded-lg border bg-background-100">
      <SettingRow
        v-for="entry in entries"
        :key="entry.path"
        :class="entry.enabled ? '' : 'opacity-60'"
        :label="nameOf(entry)"
        :label-class="entry.enabled ? '' : 'line-through'"
        :description="[priorityLine(entry), metaOf(entry.path)].filter(Boolean).join(' · ')"
      >
        <template #badge>
          <PBadge v-if="info[entry.path]?.available === false" variant="red-subtle">
            {{ t('settings.instructions.missing') }}
          </PBadge>
        </template>

        <template #default="{ labelId }">
          <PToggle
            class="mr-1"
            :model-value="entry.enabled"
            :aria-labelledby="labelId"
            @change="toggle(entry.path, $event)"
          />

          <PButton
            icon
            size="xs"
            variant="ghost"
            :title="t('settings.instructions.reveal')"
            :aria-label="t('settings.instructions.reveal')"
            @click="reveal(entry.path)"
          >
            <ITablerFolderOpen />
          </PButton>

          <PButton
            icon
            size="xs"
            variant="ghost"
            class="text-red-900"
            :title="t('settings.instructions.remove')"
            :aria-label="t('settings.instructions.remove')"
            @click="remove(entry.path)"
          >
            <ITablerTrash />
          </PButton>
        </template>

        <template #note>
          <p
            class="text-xs break-all text-foreground-secondary"
            :title="t('settings.instructions.priority')"
          >
            {{ entry.path }}
          </p>
        </template>
      </SettingRow>

      <SettingRow
        v-for="(file, index) in discovered"
        :key="file.path"
        :label="file.name"
        :description="
          [
            t('settings.instructions.injection', { n: discoveredBase + index + 1 }),
            metaOf(file.path),
          ]
            .filter(Boolean)
            .join(' · ')
        "
      >
        <template #badge>
          <PBadge>{{ t(`settings.instructions.tier.${file.tier}`) }}</PBadge>
        </template>

        <template #note>
          <p
            class="text-xs break-all text-foreground-secondary"
            :title="t('settings.instructions.priority')"
          >
            {{ file.path }}
          </p>
        </template>
      </SettingRow>
    </div>
  </SettingsSection>
</template>
