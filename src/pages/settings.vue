<script setup lang="ts">
import type { Component } from 'vue'
import AppearanceSection from '../components/settings/AppearanceSection.vue'
import ChatModesSection from '../components/settings/ChatModesSection.vue'
import CommandsSection from '../components/settings/CommandsSection.vue'
import GeneralSection from '../components/settings/GeneralSection.vue'
import InstructionsSection from '../components/settings/InstructionsSection.vue'
import McpSection from '../components/settings/McpSection.vue'
import ModelProvidersSection from '../components/settings/ModelProvidersSection.vue'
import SkillsSection from '../components/settings/SkillsSection.vue'
import ToolsSection from '../components/settings/ToolsSection.vue'
import { appSettings, appSettingsError, setSetting } from '../composables/use-app-settings.js'
import { useSidebarContext } from '../contexts/sidebar.js'
import {
  isSettingsSection,
  sectionOfEntry,
  settingsSectionEntries,
  type SettingsSection,
} from '../settings/sections.js'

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
  mcp: McpSection,
  instructions: InstructionsSection,
  skills: SkillsSection,
  commands: CommandsSection,
  chatModes: ChatModesSection,
  providers: ModelProvidersSection,
}

interface SettingsNavNode {
  value: SettingsSection | string
  label: string
  children?: { value: string; label: string }[]
}

const sectionNode = (section: SettingsSection, label: string): SettingsNavNode => {
  const children = (settingsSectionEntries[section] ?? []).map((key) => ({
    value: key,
    label: t(key),
  }))

  return children.length ? { value: section, label, children } : { value: section, label }
}

const navNodes = computed<SettingsNavNode[]>(() => [
  sectionNode('general', t('settings.sections.general.title')),
  sectionNode('appearance', t('settings.sections.appearance.title')),
  sectionNode('mcp', t('settings.sections.mcp.title')),
  sectionNode('tools', t('settings.sections.tools.title')),
  sectionNode('instructions', t('settings.sections.instructions.title')),
  sectionNode('skills', t('settings.sections.skills.title')),
  sectionNode('commands', t('settings.sections.commands.title')),
  sectionNode('chatModes', t('settings.sections.chatModes.title')),
  sectionNode('providers', t('settings.providers.title')),
])

// A click on the section that is already open emits null, which would leave the page without one;
// a click on an entry lands on the section that owns it
const selectSection = (value: unknown) => {
  if (isSettingsSection(value)) {
    active.value = value
    return
  }

  const section = sectionOfEntry(value)

  if (section) {
    active.value = section
  }
}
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

        <PScrollable class="flex-1 min-h-0" content-class="p-2" fader-direction="vertical">
          <PTree
            :data="navNodes"
            :model-value="active"
            :show-switcher="false"
            :show-checkbox="false"
            filterable
            highlight-match
            :search-placeholder="t('settings.search')"
            @update:model-value="selectSection"
          >
            <template #empty>{{ t('settings.searchEmpty') }}</template>
          </PTree>
        </PScrollable>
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
