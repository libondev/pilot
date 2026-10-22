<script setup lang="ts">
import ChevronLeftIcon from '@gdsicon/vue/chevron-left'
import ModelProvidersSection from '../components/settings/ModelProvidersSection.vue'
import SettingRow from '../components/settings/SettingRow.vue'
import {
  appSettings,
  appSettingsError,
  effectiveReduceMotion,
  setSetting,
  systemReduceMotion,
} from '../composables/use-app-settings.js'
import { useCliInstaller } from '../composables/use-cli-installer.js'
import { LOCALE_LABELS, SUPPORTED_LOCALES, isLocalePreference } from '../i18n/locales.js'

const { t } = useI18n()

const {
  installed: cliInstalled,
  busy: cliBusy,
  error: cliError,
  toggle: toggleCli,
} = useCliInstaller()

const changeReduceMotion = (value: unknown) => {
  // The OS preference cannot be overridden here; the switch is disabled whenever it is on
  if (systemReduceMotion.value) {
    return
  }

  void setSetting('reduceMotion', Boolean(value))
}

const changeRestoreRoute = (value: unknown) => {
  if (value === 'last' || value === 'home') {
    void setSetting('restoreRoute', value)
  }
}

const changeLocale = (value: unknown) => {
  if (isLocalePreference(value)) {
    void setSetting('locale', value)
  }
}
</script>

<template>
  <section class="flex-1 min-h-0 py-2 px-5 w-full overflow-y-auto">
    <div class="max-w-xl h-full space-y-4">
      <PLinkButton href="/" variant="ghost" class="-ms-3">
        <template #prefix>
          <ChevronLeftIcon />
        </template>

        {{ t('settings.backHome') }}
      </PLinkButton>

      <SettingRow :label="t('settings.cli.label')">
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

      <SettingRow :label="t('settings.motion.label')">
        <template #default="{ labelId }">
          <PToggle
            :model-value="effectiveReduceMotion"
            :disabled="systemReduceMotion"
            :aria-labelledby="labelId"
            @change="changeReduceMotion"
          />
        </template>

        <template v-if="systemReduceMotion" #note>
          <PNote>{{ t('settings.motion.locked') }}</PNote>
        </template>
      </SettingRow>

      <SettingRow :label="t('settings.startup.label')">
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

      <SettingRow :label="t('settings.language.label')">
        <template #default="{ labelId }">
          <PToggleButtonGroup
            size="xs"
            :multiple="false"
            :aria-labelledby="labelId"
            :model-value="appSettings.locale"
            @update:model-value="changeLocale"
          >
            <PToggleButton :label="t('settings.language.system')" value="system" />

            <PToggleButton
              v-for="locale in SUPPORTED_LOCALES"
              :key="locale"
              :label="LOCALE_LABELS[locale]"
              :value="locale"
            />
          </PToggleButtonGroup>
        </template>
      </SettingRow>

      <ModelProvidersSection />

      <PNote v-if="appSettingsError" variant="error" :text="appSettingsError" />
    </div>
  </section>
</template>

<route lang="yaml">
meta:
  layout: false
</route>
