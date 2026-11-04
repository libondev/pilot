<script setup lang="ts">
import { ref } from 'vue'
import { appSettings, setSetting } from '../../composables/use-app-settings.js'
import { useCliInstaller } from '../../composables/use-cli-installer.js'
import { defaultWorkspaceDir } from '../../composables/use-default-workspace.js'
import { errorText } from '../../i18n/errors.js'
import { electronApi as api } from '../../ipc/electron-api.js'
import SettingRow from './SettingRow.vue'
import SettingsSection from './SettingsSection.vue'

const { t } = useI18n()

const {
  installed: cliInstalled,
  busy: cliBusy,
  error: cliError,
  toggle: toggleCli,
} = useCliInstaller()

const defaultDirError = ref('')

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

const openLogs = () => {
  void api?.log.openFolder()
}
</script>

<template>
  <SettingsSection
    :title="t('settings.sections.general.title')"
    :description="t('settings.sections.general.description')"
  >
    <div class="divide-y rounded-lg border bg-background-100">
      <SettingRow
        :label="t('settings.defaultWorkspace.label')"
        :description="t('settings.defaultWorkspace.description')"
      >
        <PButton @click="chooseDefaultDir">
          {{ t('settings.defaultWorkspace.change') }}
        </PButton>

        <template #note>
          <div class="mbs-1.5 flex flex-wrap items-center gap-2">
            <span class="text-xs break-all text-foreground-secondary">
              {{ defaultWorkspaceDir }}
            </span>

            <PButton
              v-if="appSettings.defaultWorkspaceDir"
              variant="ghost"
              size="xs"
              @click="resetDefaultDir"
            >
              {{ t('settings.defaultWorkspace.reset') }}
            </PButton>
          </div>

          <PNote v-if="defaultDirError" variant="error" :text="defaultDirError" />
        </template>
      </SettingRow>

      <SettingRow :label="t('settings.cli.label')" :description="t('settings.cli.description')">
        <template #default="{ labelId }">
          <PToggle
            :model-value="cliInstalled"
            :loading="cliBusy"
            :aria-labelledby="labelId"
            @change="toggleCli"
          />
        </template>

        <template v-if="cliError" #note>
          <PNote variant="error" :text="cliError" />
        </template>

        <template v-else-if="cliInstalled" #note>
          <PNote variant="success" :text="t('settings.cli.installed')" />
        </template>
      </SettingRow>

      <SettingRow
        :label="t('settings.startup.label')"
        :description="t('settings.startup.description')"
      >
        <template #default="{ labelId }">
          <PToggleButtonGroup
            size="xs"
            :multiple="false"
            :aria-labelledby="labelId"
            :model-value="appSettings.restoreRoute"
            @update:model-value="changeRestoreRoute"
          >
            <PToggleButton :label="t('settings.startup.lastPage')" value="last" />
            <PToggleButton :label="t('settings.startup.homePage')" value="home" />
          </PToggleButtonGroup>
        </template>
      </SettingRow>

      <SettingRow :label="t('settings.tray.label')" :description="t('settings.tray.description')">
        <template #default="{ labelId }">
          <PToggle
            :model-value="appSettings.keepInTray"
            :aria-labelledby="labelId"
            @change="changeKeepInTray"
          />
        </template>
      </SettingRow>

      <SettingRow
        :label="t('settings.modelSwitchWarning.label')"
        :description="t('settings.modelSwitchWarning.description')"
      >
        <template #default="{ labelId }">
          <PToggle
            :model-value="appSettings.modelSwitchWarning"
            :aria-labelledby="labelId"
            @change="changeModelSwitchWarning"
          />
        </template>
      </SettingRow>

      <SettingRow :label="t('settings.log.label')" :description="t('settings.log.description')">
        <PButton @click="openLogs">{{ t('settings.log.open') }}</PButton>
      </SettingRow>
    </div>
  </SettingsSection>
</template>
