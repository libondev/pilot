// One list for the settings page: the sidebar renders it, the settings file remembers the last
// entry and a link may name one in the query.
export const settingsSections = [
  'general',
  'appearance',
  'providers',
  'agents',
  'squads',
  'mcp',
  'tools',
  'instructions',
  'skills',
  'commands',
  'hooks',
  'about',
] as const

export type SettingsSection = (typeof settingsSections)[number]

export const isSettingsSection = (value: unknown): value is SettingsSection =>
  settingsSections.includes(value as SettingsSection)

const sectionTitleKeys: Record<SettingsSection, string> = {
  general: 'settings.sections.general.title',
  appearance: 'settings.sections.appearance.title',
  agents: 'settings.sections.agents.title',
  squads: 'settings.sections.squads.title',
  mcp: 'settings.sections.mcp.title',
  tools: 'settings.sections.tools.title',
  instructions: 'settings.sections.instructions.title',
  skills: 'settings.sections.skills.title',
  commands: 'settings.sections.commands.title',
  hooks: 'settings.sections.hooks.title',
  providers: 'settings.providers.title',
  about: 'settings.sections.about.title',
}

export const sectionTitleKeyOf = (section: SettingsSection) => sectionTitleKeys[section]

// Fixed rows a section's page renders, as their label keys; list pages (mcp, instructions, skills,
// commands, providers) show data-driven rows only, so they carry no static entries.
export const settingsSectionEntries: Partial<Record<SettingsSection, readonly string[]>> = {
  general: [
    'settings.defaultWorkspace.label',
    'settings.cli.label',
    'settings.startup.label',
    'settings.tray.label',
    'settings.preventSleep.label',
    'settings.modelSwitchWarning.label',
    'settings.afterFailedRun.label',
    'settings.steeringMode.label',
    'settings.followUpMode.label',
    'settings.compaction.enabled.label',
    'settings.compaction.background.label',
  ],
  appearance: [
    'settings.motion.label',
    'settings.language.label',
    'settings.zoom.label',
    'settings.fonts.ui.label',
    'settings.fonts.code.label',
  ],
  tools: [
    'settings.tools.autoTitles.label',
    'settings.tools.followUpSuggestions.label',
    'settings.tools.advisorModel.label',
    'settings.tools.advisorEffort.label',
    'settings.tools.imageModel.label',
    'settings.tools.decisionModel.label',
    'settings.tools.limitsEnabled.label',
    'settings.tools.maxRounds.label',
    'settings.tools.maxCalls.label',
    'settings.tools.maxExtensions.label',
    'settings.tools.maxConcurrency.label',
    'settings.tools.bulk.label',
  ],
  agents: ['settings.agents.prompt.label', 'settings.agents.tools.label'],
  instructions: ['settings.customPrompt.label'],
  about: ['settings.about.version.label', 'settings.about.repository.label'],
}

export const sectionOfEntry = (entry: unknown): SettingsSection | undefined => {
  if (typeof entry !== 'string') {
    return undefined
  }

  for (const [section, entries] of Object.entries(settingsSectionEntries)) {
    if (entries?.includes(entry)) {
      return section as SettingsSection
    }
  }

  return undefined
}
