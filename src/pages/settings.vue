<script setup lang="ts">
import type { SettingsSection } from '../settings/sections.js'
import type { Component } from 'vue'
import AboutSection from '../components/settings/AboutSection.vue'
import AgentsSection from '../components/settings/AgentsSection.vue'
import AppearanceSection from '../components/settings/AppearanceSection.vue'
import CommandsSection from '../components/settings/CommandsSection.vue'
import GeneralSection from '../components/settings/GeneralSection.vue'
import HooksSection from '../components/settings/HooksSection.vue'
import InstructionsSection from '../components/settings/InstructionsSection.vue'
import McpSection from '../components/settings/McpSection.vue'
import ModelProvidersSection from '../components/settings/ModelProvidersSection.vue'
import SkillsSection from '../components/settings/SkillsSection.vue'
import SquadsSection from '../components/settings/SquadsSection.vue'
import ToolsSection from '../components/settings/ToolsSection.vue'
import { appSettingsError } from '../composables/use-app-settings.js'
import { useActiveSettingsSection } from '../settings/use-active-section.js'

const { active } = useActiveSettingsSection()

const sectionViews: Record<SettingsSection, Component> = {
  general: GeneralSection,
  appearance: AppearanceSection,
  agents: AgentsSection,
  squads: SquadsSection,
  tools: ToolsSection,
  mcp: McpSection,
  instructions: InstructionsSection,
  skills: SkillsSection,
  commands: CommandsSection,
  hooks: HooksSection,
  providers: ModelProvidersSection,
  about: AboutSection,
}
</script>

<template>
  <div
    class="h-full overflow-y-auto overflow-x-clip scrollbar-gutter-stable flex flex-col px-4 pbs-4 pbe-16"
  >
    <PAlert v-if="appSettingsError" variant="error" :text="appSettingsError" />

    <div class="w-full min-w-0 max-w-2xl">
      <KeepAlive>
        <component :is="sectionViews[active]" />
      </KeepAlive>
    </div>
  </div>
</template>
