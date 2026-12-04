<script setup lang="ts">
import type {
  InstructionChain,
  InstructionFileInfo,
} from '../../../shared/settings/instructions.js'
import type { PathSourceEntry } from '../../../shared/settings/path-source.js'
import { computed, ref } from 'vue'
import ITablerRefresh from '~icons/tabler/refresh'
import { fileNameOf } from '../../../shared/core/file-name.js'
import { formatByteSize } from '../../../shared/core/text.js'
import { useGroupTitle } from '../../composables/settings/use-group-title.js'
import { usePathSources } from '../../composables/settings/use-path-sources.js'
import { useSectionRefresh } from '../../composables/settings/use-section-refresh.js'
import { useSettingsWorkspaces } from '../../composables/settings/use-settings-workspaces.js'
import { appSettings, setSetting } from '../../composables/use-app-settings.js'
import { usePanesContext } from '../../contexts/panes.js'
import { electronApi as api } from '../../ipc/electron-api.js'
import SettingsSection from './SettingsSection.vue'

// User files lead; each workspace's discovered chain follows, read-only because those files apply
// by existing. Every saved workspace is listed, not just the open one.

const { t, n } = useI18n()

const { entries, paths, error, run, add, remove, toggle } = usePathSources(
  'instructionFiles',
  (client) => client.instructions.pick(),
)

const info = ref<Record<string, InstructionFileInfo>>({})

// The typed text lives here until it is committed; `committed` is what the settings file holds, so a
// change made elsewhere (another window, the CLI) replaces the draft without discarding half-typed
// text on every unrelated update.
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

const workspaces = useSettingsWorkspaces()

const removing = ref('')

const chains = ref<InstructionChain[]>([])

// Only the rows and the workspace list change what has to be measured; a toggle does not.
const { loading, refresh } = useSectionRefresh(
  run,
  () => [paths.value, workspaces.value.map((entry) => `${entry.id}:${entry.roots.join(',')}`)],
  async () => {
    if (!api) {
      return
    }

    const next = await api.instructions.discovered(workspaces.value)

    chains.value = next

    // One call for both lists: the discovered rows need the same size and token estimate
    const measured = await api.instructions.inspect([
      ...paths.value,
      ...next.flatMap((chain) => chain.files.map((file) => file.path)),
    ])

    info.value = Object.fromEntries(measured.map((row) => [row.path, row]))
  },
)

const nameOf = (entry: PathSourceEntry) => info.value[entry.path]?.name ?? fileNameOf(entry.path)

const metaOf = (path: string) => {
  const row = info.value[path]
  const bytes = row?.bytes ?? 0
  const tokens = row?.tokens ?? 0
  const size = formatByteSize(bytes)

  return [size, t('settings.instructions.tokens', { count: n(tokens, 'tokens') }, tokens)].join(
    ' · ',
  )
}

/** The line a row leads with; a disabled row gets none. */
const priorityLine = (entry: PathSourceEntry) => {
  const rank = priorityOf(entry)

  return rank === null
    ? t('settings.instructions.disabled')
    : t('settings.instructions.injection', { n: rank })
}

const { panel } = usePanesContext()

const reveal = (path: string) => void api?.files.reveal(path)
const preview = (path: string) => panel.open({ kind: 'file', path })

/** Injection rank among the enabled files, or `null` when the row injects nothing. */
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

const discoveredBase = computed(() => entries.value.filter((entry) => entry.enabled).length)

const headingOf = useGroupTitle()
</script>

<template>
  <SettingsSection
    :title="t('settings.sections.instructions.title')"
    :hint="t('settings.sections.instructions.hint')"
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
        {{ t('settings.instructions.add') }}
      </PButton>
    </template>

    <div class="space-y-2">
      <div class="flex items-center gap-2">
        <div class="text-sm text-foreground">
          {{ t('settings.customPrompt.label') }}
        </div>

        <InfoHint
          :label="t('settings.customPrompt.label')"
          :text="t('settings.customPrompt.hint')"
        />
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

    <PNote v-if="error" variant="error" :text="error" />

    <div v-if="loading || entries.length || chains.length" class="flex flex-col gap-4">
      <div v-if="entries.length" class="flex flex-col gap-2">
        <h3 class="text-xs font-medium text-foreground-secondary">
          {{ headingOf(t('settings.instructions.shared'), entries.length) }}
        </h3>

        <PConfirmPopover
          trigger-selector="[data-remove-source]"
          class="w-full"
          :heading="t('settings.sources.removeTitle')"
          :description="t('settings.sources.removeDescription', { name: removing })"
          :confirm-text="t('settings.sources.removeConfirm')"
          :cancel-text="t('settings.sources.cancel')"
          confirm-variant="error"
          position="bottom-end"
          :before-confirm="() => remove(removing)"
        >
          <div class="divide-y w-full rounded-lg border bg-background-100">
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
                  class="me-1"
                  :model-value="entry.enabled"
                  :aria-labelledby="labelId"
                  @change="toggle(entry.path, $event)"
                />

                <PButton
                  icon-only
                  size="xs"
                  variant="ghost"
                  :title="t('settings.instructions.reveal')"
                  :aria-label="t('settings.instructions.reveal')"
                  @click="reveal(entry.path)"
                >
                  <ITablerFolderOpen />
                </PButton>

                <PButton
                  icon-only
                  size="xs"
                  variant="ghost"
                  :title="t('settings.preview')"
                  :aria-label="t('settings.preview')"
                  @click="preview(entry.path)"
                >
                  <ITablerEye />
                </PButton>

                <PButton
                  icon-only
                  size="xs"
                  variant="ghost"
                  class="text-red-900"
                  data-remove-source
                  :title="t('settings.instructions.remove')"
                  :aria-label="t('settings.instructions.remove')"
                  :data-agent-confirm="
                    t('settings.sources.removeDescription', { name: entry.path })
                  "
                  @click="removing = entry.path"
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
          </div>
        </PConfirmPopover>
      </div>

      <div v-for="chain in chains" :key="chain.workspace.id" class="flex flex-col gap-2">
        <h3 class="text-xs font-medium text-foreground-secondary">
          {{ headingOf(chain.workspace.name, chain.files.length) }}
        </h3>

        <div class="divide-y w-full rounded-lg border bg-background-100">
          <SettingRow
            v-for="(file, index) in chain.files"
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

            <template #default>
              <PButton
                icon-only
                size="xs"
                variant="ghost"
                :title="t('settings.preview')"
                :aria-label="t('settings.preview')"
                @click="preview(file.path)"
              >
                <ITablerEye />
              </PButton>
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
      </div>
    </div>

    <PNote v-else :text="t('settings.instructions.empty')" />
  </SettingsSection>
</template>
