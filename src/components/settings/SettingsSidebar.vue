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
import { fuzzyMatch } from '../../../shared/chat/fuzzy.js'
import {
  isSettingsSection,
  settingsSectionEntries,
  type SettingsSection,
} from '../../settings/sections.js'
import { useActiveSettingsSection } from '../../settings/use-active-section.js'

// The leading column of the settings page: which section is open lives in the query, so the page's
// own content reads the same answer.
const { t } = useI18n()
const route = useRoute()
const router = useRouter()
const { active, select } = useActiveSettingsSection()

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

const iconOf = (value: unknown) => (isSettingsSection(value) ? sectionIcons[value] : undefined)

const nodeMatches = (node: { label?: unknown }, query: string) =>
  fuzzyMatch(String(node.label ?? ''), query) !== null

interface SettingsNavNode {
  value: string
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

const goBack = () => {
  const previous = router.options.history.state.back
  const path = typeof previous === 'string' ? previous.split(/[?#]/)[0] : undefined

  if (path && path.startsWith('/') && path !== '/settings') {
    router.back()
    return
  }

  void router.replace('/')
}

// A visit that names no section resumes the one left last time, so the gear lands where the user was
onMounted(() => {
  if (!route.query.section) {
    select(active.value)
  }
})
</script>

<template>
  <div class="size-full flex flex-col">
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

    <PScrollArea class="flex-1 min-h-0" content-class="p-2" fader-direction="vertical">
      <PTree
        :data="navNodes"
        :model-value="active"
        :show-switcher="false"
        :show-checkbox="false"
        filterable
        :filter-method="nodeMatches"
        highlight-match
        :search-placeholder="t('settings.search')"
        @update:model-value="select"
      >
        <template #node-icon="{ node }">
          <component :is="iconOf(node.value)" v-if="iconOf(node.value)" />
        </template>

        <template #empty>{{ t('settings.searchEmpty') }}</template>
      </PTree>
    </PScrollArea>
  </div>
</template>
