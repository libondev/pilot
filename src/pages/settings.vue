<script setup lang="ts">
import type { Component } from 'vue'
import ITablerBrain from '~icons/tabler/brain'
import ITablerFileText from '~icons/tabler/file-text'
import ITablerInfoCircle from '~icons/tabler/info-circle'
import ITablerPalette from '~icons/tabler/palette'
import ITablerPlugConnected from '~icons/tabler/plug-connected'
import ITablerRobot from '~icons/tabler/robot'
import ITablerSettings from '~icons/tabler/settings'
import ITablerSparkles from '~icons/tabler/sparkles'
import ITablerTerminal from '~icons/tabler/terminal'
import ITablerTool from '~icons/tabler/tool'
import ITablerWebhook from '~icons/tabler/webhook'
import { asyncView } from '../components/common/async-view.js'
import AppRightPanel from '../components/layout/AppRightPanel.vue'
import { appSettings, appSettingsError, setSetting } from '../composables/use-app-settings.js'
import { usePanesContext } from '../contexts/panes.js'
import {
  isSettingsSection,
  sectionOfEntry,
  settingsSectionEntries,
  type SettingsSection,
} from '../settings/sections.js'

const { t } = useI18n()
const route = useRoute()
const router = useRouter()

const { sidebar, right, sidebarMinSize, rightMinSize } = usePanesContext()
const { sizes: sidebarSizes, collapsed: sidebarCollapsed, defaultSizes: sidebarDefaults } = sidebar
const { sizes: rightSizes, collapsed: rightCollapsed, defaultSizes: rightDefaults } = right

const sectionFromQuery = (value: unknown): SettingsSection | undefined =>
  isSettingsSection(value) ? value : undefined

// A link may name a section; every other visit resumes the one the user left, so the gear button
// lands back in tools instead of resetting the sidebar on each entry
const active = ref<SettingsSection>(
  sectionFromQuery(route.query.section) ?? appSettings.value.settingsSection,
)

// The choice is remembered for the next visit and mirrored into the query, so a reload, a link to
// /settings?section=... and the recorded last route all land in the same place.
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
  general: asyncView(() => import('../components/settings/GeneralSection.vue')),
  appearance: asyncView(() => import('../components/settings/AppearanceSection.vue')),
  agents: asyncView(() => import('../components/settings/AgentsSection.vue')),
  tools: asyncView(() => import('../components/settings/ToolsSection.vue')),
  mcp: asyncView(() => import('../components/settings/McpSection.vue')),
  instructions: asyncView(() => import('../components/settings/InstructionsSection.vue')),
  skills: asyncView(() => import('../components/settings/SkillsSection.vue')),
  commands: asyncView(() => import('../components/settings/CommandsSection.vue')),
  hooks: asyncView(() => import('../components/settings/HooksSection.vue')),
  providers: asyncView(() => import('../components/settings/ModelProvidersSection.vue')),
  about: asyncView(() => import('../components/settings/AboutSection.vue')),
}

const sectionIcons: Record<SettingsSection, Component> = {
  general: ITablerSettings,
  appearance: ITablerPalette,
  agents: ITablerRobot,
  mcp: ITablerPlugConnected,
  tools: ITablerTool,
  instructions: ITablerFileText,
  skills: ITablerSparkles,
  commands: ITablerTerminal,
  hooks: ITablerWebhook,
  providers: ITablerBrain,
  about: ITablerInfoCircle,
}

const sectionIcon = (value: unknown) => (isSettingsSection(value) ? sectionIcons[value] : undefined)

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
  sectionNode('agents', t('settings.sections.agents.title')),
  sectionNode('mcp', t('settings.sections.mcp.title')),
  sectionNode('tools', t('settings.sections.tools.title')),
  sectionNode('instructions', t('settings.sections.instructions.title')),
  sectionNode('skills', t('settings.sections.skills.title')),
  sectionNode('commands', t('settings.sections.commands.title')),
  sectionNode('hooks', t('settings.sections.hooks.title')),
  sectionNode('providers', t('settings.providers.title')),
  sectionNode('about', t('settings.sections.about.title')),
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

const goBack = () => {
  const previous = router.options.history.state.back
  const path = typeof previous === 'string' ? previous.split(/[?#]/)[0] : undefined

  if (path && path.startsWith('/') && path !== '/settings') {
    router.back()
    return
  }

  void router.replace('/')
}
</script>

<template>
  <PResizable
    v-model="sidebarSizes"
    v-model:collapsed="sidebarCollapsed"
    :min-size="sidebarMinSize"
    :default-value="sidebarDefaults"
    unit="px"
    class="size-full"
  >
    <template #leading>
      <aside class="flex size-full flex-col bg-background-200">
        <div class="border-b p-2">
          <PButton
            full-width
            variant="ghost"
            align="left"
            :text="t('settings.back')"
            data-press-ok
            @click="goBack"
          >
            <template #prefix>
              <ITablerCornerUpLeft />
            </template>
          </PButton>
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
            <template #node-icon="{ node }">
              <component :is="sectionIcon(node.value)" v-if="sectionIcon(node.value)" />
            </template>

            <template #empty>{{ t('settings.searchEmpty') }}</template>
          </PTree>
        </PScrollable>
      </aside>
    </template>

    <template #trailing>
      <PResizable
        v-model="rightSizes"
        v-model:collapsed="rightCollapsed"
        reverse
        unit="px"
        :min-size="rightMinSize"
        :default-value="rightDefaults"
      >
        <template #leading>
          <div
            class="h-full overflow-y-auto overflow-x-clip scrollbar-gutter-stable flex flex-col px-4 pbs-4 pbe-12"
          >
            <PNote v-if="appSettingsError" variant="error" :text="appSettingsError" />

            <div class="w-full min-w-0 max-w-2xl">
              <component :is="sectionViews[active]" />
            </div>
          </div>
        </template>

        <template #trailing>
          <AppRightPanel />
        </template>
      </PResizable>
    </template>
  </PResizable>
</template>

<route lang="yaml">
meta:
  layout: false
</route>
