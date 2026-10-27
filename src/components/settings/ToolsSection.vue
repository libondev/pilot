<script setup lang="ts">
import type { ToolGroup, ToolInfo } from '../../../shared/tools/tool-catalog.js'
import { computed, onMounted, ref } from 'vue'
import { appSettings, setSetting } from '../../composables/use-app-settings.js'
import { errorText } from '../../i18n/errors.js'
import { electronApi as api } from '../../ipc/electron-api.js'
import SettingRow from './SettingRow.vue'
import SettingsSection from './SettingsSection.vue'

/**
 * The toggles are derived from the registry in the main process, so a new tool appears here without
 * touching this file: only its copy has to exist. The list is read once per visit; a change made by
 * another process (the CLI) shows up on the next one.
 */

const { t, te } = useI18n()

// Fixed order, so the page does not reshuffle when a tool is added
const groups: ToolGroup[] = ['workspace', 'chat']

const rows = ref<ToolInfo[]>([])
const error = ref('')

const grouped = computed(() =>
  groups
    .map((group) => ({ group, tools: rows.value.filter((row) => row.group === group) }))
    .filter((entry) => entry.tools.length > 0),
)

const labelKey = (name: string) => `tools.${name}.label`
const descriptionKey = (name: string) => `tools.${name}.description`

onMounted(async () => {
  if (!api) {
    return
  }

  try {
    rows.value = await api.tools.list()
  } catch (cause) {
    error.value = errorText(cause)

    return
  }

  // A registry cannot know the locale files, so a tool without copy would render as a bare id
  if (import.meta.env.DEV) {
    for (const row of rows.value) {
      if (!te(labelKey(row.name)) || !te(descriptionKey(row.name))) {
        console.warn(`[tools] no i18n copy for "${row.name}": add tools.${row.name} to the locales`)
      }
    }
  }
})

const toggle = (row: ToolInfo, value: unknown) => {
  if (row.locked || typeof value !== 'boolean') {
    return
  }

  // The row answers the click immediately; the main process reads the file on the next run
  row.enabled = value
  void setSetting('toolToggles', { ...appSettings.value.toolToggles, [row.name]: value })
}

const toggleLazy = (value: unknown) => {
  if (typeof value === 'boolean') {
    void setSetting('lazyTools', value)
  }
}

const setMaxRounds = (value: unknown) => {
  if (typeof value === 'number' && Number.isFinite(value)) {
    void setSetting('toolMaxRounds', Math.round(value))
  }
}

const setMaxCalls = (value: unknown) => {
  if (typeof value === 'number' && Number.isFinite(value)) {
    void setSetting('toolMaxCalls', Math.round(value))
  }
}

const setMaxExtensions = (value: unknown) => {
  if (typeof value === 'number' && Number.isFinite(value)) {
    void setSetting('toolMaxExtensions', Math.round(value))
  }
}
</script>

<template>
  <SettingsSection
    :title="t('settings.sections.tools.title')"
    :description="t('settings.sections.tools.description')"
  >
    <PNote v-if="error" variant="error" :text="error" />

    <div class="divide-y rounded-lg border bg-background-100">
      <SettingRow
        :label="t('settings.tools.lazy.label')"
        :description="t('settings.tools.lazy.description')"
      >
        <template #default="{ labelId }">
          <PToggle
            :model-value="appSettings.lazyTools"
            :aria-labelledby="labelId"
            @change="toggleLazy"
          />
        </template>
      </SettingRow>
      <SettingRow
        :label="t('settings.tools.maxRounds.label')"
        :description="t('settings.tools.maxRounds.description')"
      >
        <template #default="{ labelId }">
          <PNumberInput
            :model-value="appSettings.toolMaxRounds"
            :min="1"
            :max="200"
            class="w-40"
            :aria-labelledby="labelId"
            @change="setMaxRounds"
          />
        </template>
      </SettingRow>
      <SettingRow
        :label="t('settings.tools.maxCalls.label')"
        :description="t('settings.tools.maxCalls.description')"
      >
        <template #default="{ labelId }">
          <PNumberInput
            :model-value="appSettings.toolMaxCalls"
            :min="1"
            :max="1000"
            class="w-40"
            :aria-labelledby="labelId"
            @change="setMaxCalls"
          />
        </template>
      </SettingRow>
      <SettingRow
        :label="t('settings.tools.maxExtensions.label')"
        :description="t('settings.tools.maxExtensions.description')"
      >
        <template #default="{ labelId }">
          <PNumberInput
            :model-value="appSettings.toolMaxExtensions"
            :min="0"
            :max="10"
            class="w-40"
            :aria-labelledby="labelId"
            @change="setMaxExtensions"
          />
        </template>
      </SettingRow>
    </div>

    <div v-for="entry in grouped" :key="entry.group" class="space-y-2">
      <h3 class="text-xs font-medium text-foreground-secondary">
        {{ t(`settings.tools.groups.${entry.group}`) }}
      </h3>

      <div class="divide-y rounded-lg border bg-background-100">
        <SettingRow
          v-for="row in entry.tools"
          :key="row.name"
          :label="t(labelKey(row.name))"
          :label-suffix="`(${row.name})`"
          :description="t(descriptionKey(row.name))"
        >
          <template #default="{ labelId }">
            <PToggle
              :model-value="row.enabled"
              :disabled="row.locked"
              :aria-labelledby="labelId"
              @change="toggle(row, $event)"
            />
          </template>
        </SettingRow>
      </div>
    </div>
  </SettingsSection>
</template>
