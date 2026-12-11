<script setup lang="ts">
import type { SettingsSection } from '../settings/sections.js'
import type { Component } from 'vue'
import { asyncView } from '../components/common/async-view.js'
import { appSettingsError } from '../composables/use-app-settings.js'
import { useActiveSettingsSection } from '../settings/use-active-section.js'

const { active } = useActiveSettingsSection()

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
</script>

<template>
  <div
    class="h-full overflow-y-auto overflow-x-clip scrollbar-gutter-stable flex flex-col px-4 pbs-4 pbe-12"
  >
    <PAlert v-if="appSettingsError" variant="error" :text="appSettingsError" />

    <div class="w-full min-w-0 max-w-2xl">
      <component :is="sectionViews[active]" />
    </div>
  </div>
</template>

<route lang="yaml">
meta:
  sidebar: settings
</route>
