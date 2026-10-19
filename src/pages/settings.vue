<script setup lang="ts">
import ChevronLeftIcon from '@gdsicon/vue/chevron-left'
import { onMounted, ref } from 'vue'
import {
  appSettings,
  appSettingsError,
  effectiveReduceMotion,
  setLocale,
  setReduceMotion,
  setRestoreRoute,
  systemReduceMotion,
} from '../composables/use-app-settings.js'
import { LOCALE_LABELS, SUPPORTED_LOCALES, isLocalePreference } from '../i18n/locales.js'

const { t } = useI18n()

const api = window.electronAPI
const installed = ref(false)
const busy = ref(false)
const installError = ref('')

const describe = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause))

const toggleCli = async (value: unknown) => {
  busy.value = true
  installError.value = ''

  try {
    await (value ? api.cli.install() : api.cli.uninstall())
    installed.value = await api.cli.status()
  } catch (cause) {
    installError.value = describe(cause)
  } finally {
    busy.value = false
  }
}

const changeReduceMotion = (value: unknown) => {
  // The OS preference cannot be overridden here; the switch is disabled whenever it is on
  if (systemReduceMotion.value) {
    return
  }

  void setReduceMotion(Boolean(value))
}

const changeRestoreRoute = (value: unknown) => {
  if (value === 'last' || value === 'home') {
    void setRestoreRoute(value)
  }
}

const changeLocale = (value: unknown) => {
  if (isLocalePreference(value)) {
    void setLocale(value)
  }
}

onMounted(async () => {
  try {
    installed.value = await api.cli.status()
  } catch (cause) {
    installError.value = describe(cause)
  }
})
</script>

<template>
  <section class="flex-1 min-h-0 p-4 space-y-4 overflow-y-auto">
    <PLinkButton href="/" variant="ghost" class="-ms-2">
      <template #prefix>
        <ChevronLeftIcon />
      </template>

      {{ t('backHome') }}
    </PLinkButton>

    <div>
      <PToggle
        :model-value="installed"
        :loading="busy"
        :active-label="t('cli.label')"
        @change="toggleCli"
      />
    </div>

    <div>
      <PToggle
        :model-value="effectiveReduceMotion"
        :disabled="systemReduceMotion"
        :active-label="t('motion.label')"
        @change="changeReduceMotion"
      />

      <PNote v-if="systemReduceMotion" size="sm" class="mt-2">
        {{ t('motion.locked') }}
      </PNote>
    </div>

    <div class="flex items-center gap-3">
      <span class="text-sm">{{ t('startup.label') }}</span>

      <PToggleButtonGroup
        :multiple="false"
        :model-value="appSettings.restoreRoute"
        @update:model-value="changeRestoreRoute"
      >
        <PToggleButton :label="t('startup.lastPage')" value="last" />
        <PToggleButton :label="t('startup.homePage')" value="home" />
      </PToggleButtonGroup>
    </div>

    <div class="flex items-center gap-3">
      <span class="text-sm">{{ t('language.label') }}</span>

      <PToggleButtonGroup
        :multiple="false"
        :model-value="appSettings.locale"
        @update:model-value="changeLocale"
      >
        <PToggleButton :label="t('language.system')" value="system" />

        <PToggleButton
          v-for="locale in SUPPORTED_LOCALES"
          :key="locale"
          :label="LOCALE_LABELS[locale]"
          :value="locale"
        />
      </PToggleButtonGroup>
    </div>

    <PNote v-if="installError" variant="error" :text="installError" />
    <PNote v-else-if="appSettingsError" variant="error" :text="appSettingsError" />
    <PNote v-else-if="installed" variant="success" :text="t('cli.installed')" />
  </section>
</template>

<route lang="yaml">
meta:
  layout: false
</route>

<i18n lang="json">
{
  "en": {
    "backHome": "Back Home",
    "cli": {
      "installed": "Installation succeeded",
      "label": "Enable CLI"
    },
    "language": {
      "label": "Language",
      "system": "System"
    },
    "motion": {
      "label": "Reduce motion",
      "locked": "Your system is set to reduce motion, so animations are off here and this switch is locked. The system preference reflects an accessibility need, so the app follows it until you turn it off in your system settings."
    },
    "startup": {
      "homePage": "Home page",
      "label": "On startup",
      "lastPage": "Last page"
    }
  },
  "zh-CN": {
    "backHome": "返回首页",
    "cli": {
      "installed": "安装成功",
      "label": "启用 CLI"
    },
    "language": {
      "label": "语言",
      "system": "跟随系统"
    },
    "motion": {
      "label": "减少动态效果",
      "locked": "系统已设置为减少动态效果，因此这里的动画已关闭，该开关也已锁定。系统偏好反映的是无障碍需求，应用会一直遵循它，直到你在系统设置中关闭。"
    },
    "startup": {
      "homePage": "首页",
      "label": "启动时",
      "lastPage": "上次的页面"
    }
  }
}
</i18n>
