<script setup lang="ts">
import { computed, reactive, watch } from 'vue'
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

const localeOptions = computed(() => [
  { label: t('settings.language.system'), value: 'system' },
  ...SUPPORTED_LOCALES.map((locale) => ({ label: LOCALE_LABELS[locale], value: locale })),
])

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
  <SettingsSection :title="$t('settings.sections.appearance.title')">
    <div class="divide-y rounded-lg border bg-background-100">
      <SettingRow :label="$t('settings.motion.label')">
        <template #default="{ labelId }">
          <PSwitch
            :model-value="effectiveReduceMotion"
            :disabled="systemReduceMotion"
            :aria-labelledby="labelId"
            @change="changeReduceMotion"
          />
        </template>

        <template v-if="systemReduceMotion" #note>
          <PAlert>{{ $t('settings.motion.locked') }}</PAlert>
        </template>
      </SettingRow>

      <SettingRow :label="$t('settings.language.label')">
        <template #default="{ labelId }">
          <PSelect
            class="w-40"
            :aria-labelledby="labelId"
            :model-value="appSettings.locale"
            :options="localeOptions"
            @update:model-value="changeLocale"
          />
        </template>
      </SettingRow>

      <SettingRow :label="$t('settings.zoom.label')">
        <template #default="{ labelId }">
          <PSelect
            class="w-40"
            :aria-labelledby="labelId"
            :model-value="appSettings.zoom"
            :options="zoomOptions"
            @update:model-value="changeZoom"
          />
        </template>
      </SettingRow>

      <SettingRow :label="$t('settings.fonts.ui.label')" :hint="$t('settings.fonts.ui.hint')">
        <template #default="{ labelId }">
          <PInput
            v-model="fontDrafts.uiFont"
            class="w-40"
            clearable
            :placeholder="$t('settings.fonts.default')"
            :aria-labelledby="labelId"
            @change="changeFont('uiFont', $event)"
          />
        </template>
      </SettingRow>

      <SettingRow :label="$t('settings.fonts.code.label')" :hint="$t('settings.fonts.code.hint')">
        <template #default="{ labelId }">
          <PInput
            v-model="fontDrafts.codeFont"
            class="w-40"
            clearable
            :placeholder="$t('settings.fonts.default')"
            :aria-labelledby="labelId"
            @change="changeFont('codeFont', $event)"
          />
        </template>
      </SettingRow>
    </div>
  </SettingsSection>
</template>
