<script setup lang="ts">
import type { SettingsSection } from '../settings/sections.js'
import type { Component } from 'vue'
import AppearanceSection from '../components/settings/AppearanceSection.vue'
import GeneralSection from '../components/settings/GeneralSection.vue'
import InstructionsSection from '../components/settings/InstructionsSection.vue'
import ModelProvidersSection from '../components/settings/ModelProvidersSection.vue'
import ToolsSection from '../components/settings/ToolsSection.vue'
import { appSettings, appSettingsError, setSetting } from '../composables/use-app-settings.js'
import { useSidebarContext } from '../contexts/sidebar.js'
import { isSettingsSection } from '../settings/sections.js'

const { t } = useI18n()
const route = useRoute()
const router = useRouter()

const { sizes, collapsed, minSize, defaultSizes } = useSidebarContext()

const sectionFromQuery = (value: unknown): SettingsSection | undefined =>
  isSettingsSection(value) ? value : undefined

// A link may name a section; every other visit resumes the one the user left, so the gear button
// lands back in tools instead of resetting the sidebar on each entry
const active = ref<SettingsSection>(
  sectionFromQuery(route.query.section) ?? appSettings.value.settingsSection,
)

// The choice is remembered for the next visit and mirrored into the query, so a reload, a link to
// /settings?section=... and the recorded last route all land in the same place. Immediate, because a
// link that names a section is also the section the user is now on.
watch(
  active,
  (value) => {
    if (appSettings.value.settingsSection !== value) {
      void setSetting('settingsSection', value)
    }

    if (route.query.section !== value) {
      void router.replace({ query: { ...route.query, section: value } })
    }
  },
  { immediate: true },
)

watch(
  () => route.query.section,
  (value) => {
    active.value = sectionFromQuery(value) ?? appSettings.value.settingsSection
  },
)

const sectionViews: Record<SettingsSection, Component> = {
  general: GeneralSection,
  appearance: AppearanceSection,
  tools: ToolsSection,
  instructions: InstructionsSection,
  providers: ModelProvidersSection,
}

const navOptions = computed(() => [
  {
    type: 'group' as const,
    label: t('settings.nav.basics'),
    options: [
      { value: 'general', label: t('settings.sections.general.title') },
      { value: 'appearance', label: t('settings.sections.appearance.title') },
    ],
  },
  {
    type: 'group' as const,
    label: t('settings.nav.agent'),
    options: [
      { value: 'tools', label: t('settings.sections.tools.title') },
      { value: 'instructions', label: t('settings.sections.instructions.title') },
      { value: 'providers', label: t('settings.providers.title') },
    ],
  },
])
</script>

<template>
  <PResizable
    v-model="sizes"
    v-model:collapsed="collapsed"
    :min-size="minSize"
    :default-value="defaultSizes"
    unit="px"
    class="size-full"
  >
    <template #leading>
      <aside class="flex size-full flex-col bg-background-200">
        <div class="border-b p-2">
          <PLinkButton full-width variant="ghost" :text="t('settings.backHome')" href="/">
            <template #prefix>
              <ITablerCornerUpLeft />
            </template>
          </PLinkButton>
        </div>

        <PList
          v-model="active"
          :options="navOptions"
          class="min-h-0 flex-1 bg-background-200!"
          item-class="pe-2! data-[checked=true]:bg-gray-alpha-100 [&_.pxd-list-item--checked]:hidden"
        >
          <template #item="{ item }">
            <span class="flex min-w-0 items-center gap-2 truncate text-sm">
              {{ item.label }}
            </span>
          </template>
        </PList>
      </aside>
    </template>

    <template #trailing>
      <div class="h-full overflow-y-auto flex flex-col px-6 pbs-4 pbe-16">
        <PNote v-if="appSettingsError" variant="error" :text="appSettingsError" />

        <div class="max-w-2xl">
          <component :is="sectionViews[active]" />
        </div>
      </div>
    </template>
  </PResizable>
</template>

<route lang="yaml">
meta:
  layout: false
</route>
