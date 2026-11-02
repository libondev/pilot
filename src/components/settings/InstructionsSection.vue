<script setup lang="ts">
import type {
  DiscoveredInstructionFile,
  InstructionFileInfo,
} from '../../../shared/settings/instructions.js'
import type { PathSourceEntry } from '../../../shared/settings/path-source.js'
import { computed, onMounted, ref, watch } from 'vue'
import ITablerRefresh from '~icons/tabler/refresh'
import {
  usePathSources,
  useWorkspaceRootPaths,
} from '../../composables/settings/use-path-sources.js'
import { appSettings, setSetting } from '../../composables/use-app-settings.js'
import { electronApi as api } from '../../ipc/electron-api.js'
import SettingsSection from './SettingsSection.vue'

/**
 * The user's own instruction files. The files a workspace chain discovers on its own are listed
 * read-only below: they belong to the workspace a conversation is filed under, while this page is
 * one page for the whole app, and they apply without being added.
 */

const { t, n } = useI18n()

const { entries, paths, error, run, add, remove, toggle } = usePathSources(
  'instructionFiles',
  (client) => client.instructions.pick(),
)

const info = ref<Record<string, InstructionFileInfo>>({})

/**
 * The custom block. PTextarea is controlled by model-value, so the typed text lives here until it is
 * committed; `committed` is what the settings file currently holds, which is what lets a change made
 * elsewhere (another window, or the CLI) replace the draft without throwing away half-typed text on
 * every unrelated settings update.
 */
const customDraft = ref(appSettings.value.customPrompt)
let committed = appSettings.value.customPrompt

watch(
  () => appSettings.value.customPrompt,
  (value) => {
    if (value !== committed) {
      committed = value
      customDraft.value = value
    }
  },
)

const commitCustomPrompt = (value: unknown) => {
  const text = typeof value === 'string' ? value : customDraft.value

  if (text === committed) {
    return
  }

  committed = text
  customDraft.value = text
  void setSetting('customPrompt', text)
}

/** The workspace the discovered list reflects. */
const rootPaths = useWorkspaceRootPaths()

const discovered = ref<DiscoveredInstructionFile[]>([])

const refresh = () =>
  run(async () => {
    if (!api) {
      return
    }

    const chain = await api.instructions.discovered(rootPaths.value)

    discovered.value = chain

    // One call for both lists: the discovered rows need the same size and token estimate
    const measured = await api.instructions.inspect([
      ...paths.value,
      ...chain.map((file) => file.path),
    ])

    info.value = Object.fromEntries(measured.map((row) => [row.path, row]))
  })

onMounted(refresh)
// Adding or removing a row changes what has to be measured; a switch does not
watch(() => paths.value.join('\n'), refresh)
watch(rootPaths, refresh)

const nameOf = (entry: PathSourceEntry) =>
  info.value[entry.path]?.name ?? entry.path.split(/[\\/]/).pop() ?? entry.path

const metaOf = (path: string) => {
  const row = info.value[path]
  const bytes = row?.bytes ?? 0
  const tokens = row?.tokens ?? 0
  const size = bytes < 1024 ? `${bytes} B` : `${(bytes / 1024).toFixed(1)} KB`

  return [size, t('settings.instructions.tokens', { count: n(tokens, 'tokens') }, tokens)].join(
    ' · ',
  )
}

/** The line a row leads with: where the file sits in the injection order, disabled files excepted. */
const priorityLine = (entry: PathSourceEntry) => {
  const rank = priorityOf(entry)

  return rank === null
    ? t('settings.instructions.disabled')
    : t('settings.instructions.injection', { n: rank })
}

const reveal = (path: string) => void api?.instructions.reveal(path)

/** Injection rank among the user's enabled files; a disabled row injects nothing and gets none. */
const priorityOf = (entry: PathSourceEntry): number | null => {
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
      <PButton
        icon
        :title="t('settings.refresh')"
        :aria-label="t('settings.refresh')"
        @click="refresh"
      >
        <ITablerRefresh />
      </PButton>

      <PButton variant="primary" @click="add">
        {{ t('settings.instructions.add') }}
      </PButton>
    </template>

    <div class="space-y-2">
      <div>
        <div class="text-sm text-foreground">
          {{ t('settings.customPrompt.label') }}
        </div>
        <p class="text-xs mt-0.5 text-foreground-secondary">
          {{ t('settings.customPrompt.description') }}
        </p>
      </div>

      <PTextarea
        v-model="customDraft"
        :rows="5"
        :max-length="20000"
        trim-overflow
        show-word-limit
        :placeholder="t('settings.customPrompt.placeholder')"
        @change="commitCustomPrompt"
      />
    </div>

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
        :label="nameOf(entry)"
        :label-class="entry.enabled ? '' : 'line-through text-foreground-secondary'"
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
