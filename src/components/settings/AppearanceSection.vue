<script setup lang="ts">
import { reactive, watch } from 'vue'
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
  void setSetting('reduceMotion', Boolean(value))
}

const changeLocale = (value: unknown) => {
  if (isLocalePreference(value)) {
    void setSetting('locale', value)
  }
}

const zoomOptions = zoomPercents.map((percent) => ({ label: `${percent}%`, value: percent }))

const changeZoom = (value: unknown) => {
  if (isZoomPercent(value)) {
    void setSetting('zoom', value)
  }
}

// PInput is controlled by model-value, so the typed text needs somewhere to live until it is committed
const fontDrafts = reactive({
  uiFont: appSettings.value.uiFont,
  codeFont: appSettings.value.codeFont,
})

watch(appSettings, (value) => {
  fontDrafts.uiFont = value.uiFont
  fontDrafts.codeFont = value.codeFont
})

const changeFont = (name: 'uiFont' | 'codeFont', value: unknown) => {
  if (typeof value !== 'string') {
    return
  }

  fontDrafts[name] = value.trim()
  void setSetting(name, fontDrafts[name])
}
</script>

<template>
  <SettingsSection
    :title="t('settings.sections.appearance.title')"
    :description="t('settings.sections.appearance.description')"
  >
    <div class="divide-y rounded-lg border bg-background-100">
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
          <PSelect
            class="min-w-24"
            :aria-labelledby="labelId"
            :model-value="appSettings.zoom"
            :options="zoomOptions"
            @update:model-value="changeZoom"
          />
        </template>
      </SettingRow>

      <SettingRow
        :label="t('settings.fonts.ui.label')"
        :description="t('settings.fonts.ui.description')"
      >
        <template #default="{ labelId }">
          <PInput
            v-model="fontDrafts.uiFont"
            class="w-40"
            clearable
            :placeholder="t('settings.fonts.default')"
            :aria-labelledby="labelId"
            @change="changeFont('uiFont', $event)"
          />
        </template>
      </SettingRow>

      <SettingRow
        :label="t('settings.fonts.code.label')"
        :description="t('settings.fonts.code.description')"
      >
        <template #default="{ labelId }">
          <PInput
            v-model="fontDrafts.codeFont"
            class="w-40"
            clearable
            :placeholder="t('settings.fonts.default')"
            :aria-labelledby="labelId"
            @change="changeFont('codeFont', $event)"
          />
        </template>
      </SettingRow>
    </div>
  </SettingsSection>
</template>
