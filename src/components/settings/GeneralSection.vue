<script setup lang="ts">
import { useMessage } from 'pxd/composables/use-message'
import { isChatAfterFailedRunPolicy, isChatQueueDrainMode } from '../../../shared/chat/chat.js'
import { appSettings, setSetting } from '../../composables/use-app-settings.js'
import { useCliInstaller } from '../../composables/use-cli-installer.js'
import { defaultWorkspaceDir } from '../../composables/use-default-workspace.js'
import { errorText } from '../../i18n/errors.js'
import { electronApi as api } from '../../ipc/electron-api.js'
import CompactionSettings from './CompactionSettings.vue'
import SettingRow from './SettingRow.vue'
import SettingsSection from './SettingsSection.vue'

const { installed: cliInstalled, busy: cliBusy, toggle: toggleCli } = useCliInstaller()

const chooseDefaultDir = async () => {
  try {
    const picked = await api?.settings.pickFolder()

    if (picked) {
      await setSetting('defaultWorkspaceDir', picked)
    }
  } catch (cause) {
    useMessage(errorText(cause), { variant: 'error' })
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

const changePreventSleep = (value: unknown) => {
  if (typeof value === 'boolean') {
    void setSetting('preventSleepWhileRunning', value)
  }
}

const changeModelSwitchWarning = (value: unknown) => {
  if (typeof value === 'boolean') {
    void setSetting('modelSwitchWarning', value)
  }
}

const changeAfterFailedRun = (value: unknown) => {
  if (isChatAfterFailedRunPolicy(value)) {
    void setSetting('afterFailedRun', value)
  }
}

const changeSteeringMode = (value: unknown) => {
  if (isChatQueueDrainMode(value)) {
    void setSetting('steeringMode', value)
  }
}

const changeFollowUpMode = (value: unknown) => {
  if (isChatQueueDrainMode(value)) {
    void setSetting('followUpMode', value)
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

        <template v-if="cliInstalled" #note>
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
        :label="$t('settings.preventSleep.label')"
        :hint="$t('settings.preventSleep.hint')"
      >
        <template #default="{ labelId }">
          <PSwitch
            :model-value="appSettings.preventSleepWhileRunning"
            :aria-labelledby="labelId"
            @change="changePreventSleep"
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

      <SettingRow
        :label="$t('settings.afterFailedRun.label')"
        :hint="$t('settings.afterFailedRun.hint')"
      >
        <template #default="{ labelId }">
          <PToggleButtonGroup
            size="xs"
            :multiple="false"
            :aria-labelledby="labelId"
            :model-value="appSettings.afterFailedRun"
            @update:model-value="changeAfterFailedRun"
          >
            <PToggleButton :label="$t('settings.afterFailedRun.keep')" value="keep" />
            <PToggleButton :label="$t('settings.afterFailedRun.continue')" value="continue" />
            <PToggleButton :label="$t('settings.afterFailedRun.withdraw')" value="withdraw" />
          </PToggleButtonGroup>
        </template>
      </SettingRow>

      <SettingRow
        :label="$t('settings.steeringMode.label')"
        :hint="$t('settings.steeringMode.hint')"
      >
        <template #default="{ labelId }">
          <PToggleButtonGroup
            size="xs"
            :multiple="false"
            :aria-labelledby="labelId"
            :model-value="appSettings.steeringMode"
            @update:model-value="changeSteeringMode"
          >
            <PToggleButton :label="$t('settings.steeringMode.one')" value="one" />
            <PToggleButton :label="$t('settings.steeringMode.all')" value="all" />
          </PToggleButtonGroup>
        </template>
      </SettingRow>

      <SettingRow
        :label="$t('settings.followUpMode.label')"
        :hint="$t('settings.followUpMode.hint')"
      >
        <template #default="{ labelId }">
          <PToggleButtonGroup
            size="xs"
            :multiple="false"
            :aria-labelledby="labelId"
            :model-value="appSettings.followUpMode"
            @update:model-value="changeFollowUpMode"
          >
            <PToggleButton :label="$t('settings.followUpMode.one')" value="one" />
            <PToggleButton :label="$t('settings.followUpMode.all')" value="all" />
          </PToggleButtonGroup>
        </template>
      </SettingRow>

      <SettingRow :label="$t('settings.log.label')" :hint="$t('settings.log.hint')">
        <PButton @click="openLogs">{{ $t('settings.log.open') }}</PButton>
      </SettingRow>
    </div>

    <CompactionSettings class="mbs-6" />
  </SettingsSection>
</template>
