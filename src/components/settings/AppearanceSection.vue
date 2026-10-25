<script setup lang="ts">
import { isZoomPercent, zoomPercents } from '../../../shared/settings/zoom.js'
import {
  appSettings,
  effectiveReduceMotion,
  setSetting,
  systemReduceMotion,
} from '../../composables/use-app-settings.js'
import { LOCALE_LABELS, SUPPORTED_LOCALES, isLocalePreference } from '../../i18n/locales.js'
import SettingRow from './SettingRow.vue'
import SettingsSection from './SettingsSection.vue'

const { t } = useI18n()

const changeReduceMotion = (value: unknown) => {
  // The OS preference cannot be overridden here; the switch is disabled whenever it is on
  if (systemReduceMotion.value) {
    return
  }

  void setSetting('reduceMotion', Boolean(value))
}

const changeLocale = (value: unknown) => {
  if (isLocalePreference(value)) {
    void setSetting('locale', value)
  }
}

const changeZoom = (value: unknown) => {
  if (isZoomPercent(value)) {
    void setSetting('zoom', value)
  }
}
</script>

<template>
  <SettingsSection
    :title="t('settings.sections.appearance.title')"
    :description="t('settings.sections.appearance.description')"
  >
    <div class="divide-y rounded-xl border bg-background-100">
      <SettingRow
        :label="t('settings.motion.label')"
        :description="t('settings.motion.description')"
      >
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

      <SettingRow
        :label="t('settings.language.label')"
        :description="t('settings.language.description')"
      >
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

      <SettingRow :label="t('settings.zoom.label')" :description="t('settings.zoom.description')">
        <template #default="{ labelId }">
          <PToggleButtonGroup
            size="xs"
            :multiple="false"
            :aria-labelledby="labelId"
            :model-value="appSettings.zoom"
            @update:model-value="changeZoom"
          >
            <PToggleButton
              v-for="percent in zoomPercents"
              :key="percent"
              :label="`${percent}%`"
              :value="percent"
            />
          </PToggleButtonGroup>
        </template>
      </SettingRow>
    </div>
  </SettingsSection>
</template>
