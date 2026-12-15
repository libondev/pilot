<script setup lang="ts">
import { computed, shallowRef } from 'vue'
import { modelValueOf } from '../../../shared/chat/chat.js'
import { availableModels } from '../../composables/chat/catalog.js'
import { appSettings, setSetting } from '../../composables/use-app-settings.js'
import { useCliInstaller } from '../../composables/use-cli-installer.js'
import { defaultWorkspaceDir } from '../../composables/use-default-workspace.js'
import { errorText } from '../../i18n/errors.js'
import { electronApi as api } from '../../ipc/electron-api.js'
import SettingRow from './SettingRow.vue'
import SettingsSection from './SettingsSection.vue'

const {
  installed: cliInstalled,
  busy: cliBusy,
  error: cliError,
  toggle: toggleCli,
} = useCliInstaller()

const { t } = useI18n()

const defaultDirError = shallowRef('')

const chooseDefaultDir = async () => {
  try {
    const picked = await api?.settings.pickFolder()

    if (picked) {
      await setSetting('defaultWorkspaceDir', picked)
    }

    defaultDirError.value = ''
  } catch (cause) {
    defaultDirError.value = errorText(cause)
  }
}

const resetDefaultDir = () => void setSetting('defaultWorkspaceDir', '')

const changeRestoreRoute = (value: unknown) => {
  if (value === 'last' || value === 'home') {
    void setSetting('restoreRoute', value)
  }
}

const changeKeepInTray = (value: unknown) => {
  if (typeof value === 'boolean') {
    void setSetting('keepInTray', value)
  }
}

const changeModelSwitchWarning = (value: unknown) => {
  if (typeof value === 'boolean') {
    void setSetting('modelSwitchWarning', value)
  }
}

const changeFollowUpSuggestions = (value: unknown) => {
  if (typeof value === 'boolean') {
    void setSetting('followUpSuggestions', value)
  }
}

const changeAutoTitles = (value: unknown) => {
  if (typeof value === 'boolean') {
    void setSetting('autoTitles', value)
  }
}

const titleModelOptions = computed(() => [
  { value: '', label: t('settings.modelInherit') },
  ...availableModels.value.map((model) => ({
    value: modelValueOf(model),
    label: `${model.providerName}/${model.modelName}`,
  })),
])

const titleModelValue = computed(() => {
  const stored = appSettings.value.titleModel

  return titleModelOptions.value.some((option) => option.value === stored) ? stored : ''
})

const setTitleModel = (value: unknown) => {
  if (typeof value === 'string') {
    void setSetting('titleModel', value)
  }
}

const suggestionModelOptions = computed(() => [
  { value: '', label: t('settings.modelInherit') },
  ...availableModels.value.map((model) => ({
    value: modelValueOf(model),
    label: `${model.providerName}/${model.modelName}`,
  })),
])

// A stored model that no longer resolves falls back to the chat's own, which is what the select shows
const suggestionModelValue = computed(() => {
  const stored = appSettings.value.suggestionModel

  return suggestionModelOptions.value.some((option) => option.value === stored) ? stored : ''
})

const setSuggestionModel = (value: unknown) => {
  if (typeof value === 'string') {
    void setSetting('suggestionModel', value)
  }
}

const openLogs = () => {
  void api?.log.openFolder()
}
</script>

<template>
  <SettingsSection :title="$t('settings.sections.general.title')">
    <div class="divide-y rounded-lg border bg-background-100">
      <SettingRow
        :label="$t('settings.defaultWorkspace.label')"
        :hint="$t('settings.defaultWorkspace.hint')"
      >
        <PButton v-if="appSettings.defaultWorkspaceDir" variant="ghost" @click="resetDefaultDir">
          {{ $t('settings.defaultWorkspace.reset') }}
        </PButton>
        <PButton :data-agent-confirm="$t('settings.pickerConfirm')" @click="chooseDefaultDir">
          {{ $t('settings.defaultWorkspace.change') }}
        </PButton>

        <template #note>
          <div class="text-xs break-all -mbs-1 text-foreground-secondary">
            {{ defaultWorkspaceDir }}
          </div>

          <PAlert v-if="defaultDirError" variant="error" :text="defaultDirError" />
        </template>
      </SettingRow>

      <SettingRow :label="$t('settings.startup.label')">
        <template #default="{ labelId }">
          <PToggleButtonGroup
            size="xs"
            :multiple="false"
            :aria-labelledby="labelId"
            :model-value="appSettings.restoreRoute"
            @update:model-value="changeRestoreRoute"
          >
            <PToggleButton :label="$t('settings.startup.lastPage')" value="last" />
            <PToggleButton :label="$t('settings.startup.homePage')" value="home" />
          </PToggleButtonGroup>
        </template>
      </SettingRow>

      <SettingRow :label="$t('settings.cli.label')">
        <template #default="{ labelId }">
          <PSwitch
            :model-value="cliInstalled"
            :loading="cliBusy"
            :aria-labelledby="labelId"
            :data-agent-confirm="$t('settings.cli.confirm')"
            @change="toggleCli"
          />
        </template>

        <template v-if="cliError" #note>
          <PAlert variant="error" :text="cliError" />
        </template>

        <template v-else-if="cliInstalled" #note>
          <PAlert variant="success" :text="$t('settings.cli.installed')" />
        </template>
      </SettingRow>

      <SettingRow :label="$t('settings.tray.label')" :hint="$t('settings.tray.hint')">
        <template #default="{ labelId }">
          <PSwitch
            :model-value="appSettings.keepInTray"
            :aria-labelledby="labelId"
            @change="changeKeepInTray"
          />
        </template>
      </SettingRow>

      <SettingRow
        :label="$t('settings.modelSwitchWarning.label')"
        :hint="$t('settings.modelSwitchWarning.hint')"
      >
        <template #default="{ labelId }">
          <PSwitch
            :model-value="appSettings.modelSwitchWarning"
            :aria-labelledby="labelId"
            @change="changeModelSwitchWarning"
          />
        </template>
      </SettingRow>

      <SettingRow :label="$t('settings.autoTitles.label')" :hint="$t('settings.autoTitles.hint')">
        <template #default="{ labelId }">
          <div class="flex items-center gap-2">
            <PSelect
              class="w-40"
              filterable
              position="bottom-end"
              :disabled="!appSettings.autoTitles"
              :aria-label="$t('settings.titleModel.label')"
              :model-value="titleModelValue"
              :options="titleModelOptions"
              @update:model-value="setTitleModel"
            />

            <PSwitch
              :model-value="appSettings.autoTitles"
              :aria-labelledby="labelId"
              @change="changeAutoTitles"
            />
          </div>
        </template>
      </SettingRow>

      <SettingRow
        :label="$t('settings.followUpSuggestions.label')"
        :hint="$t('settings.followUpSuggestions.hint')"
      >
        <template #default="{ labelId }">
          <div class="flex items-center gap-2">
            <PSelect
              class="w-40"
              filterable
              position="bottom-end"
              :disabled="!appSettings.followUpSuggestions"
              :aria-label="$t('settings.followUpSuggestions.model.label')"
              :model-value="suggestionModelValue"
              :options="suggestionModelOptions"
              @update:model-value="setSuggestionModel"
            />

            <PSwitch
              :model-value="appSettings.followUpSuggestions"
              :aria-labelledby="labelId"
              @change="changeFollowUpSuggestions"
            />
          </div>
        </template>
      </SettingRow>

      <SettingRow :label="$t('settings.log.label')" :hint="$t('settings.log.hint')">
        <PButton @click="openLogs">{{ $t('settings.log.open') }}</PButton>
      </SettingRow>
    </div>
  </SettingsSection>
</template>
