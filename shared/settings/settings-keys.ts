// The settings file stays flat: every key is "module.name" and nothing is nested.
export const settingsKeys = {
  appearance: {
    reduceMotion: 'appearance.reduceMotion',
    sidebarWidth: 'appearance.sidebarWidth',
    sidebarCollapsed: 'appearance.sidebarCollapsed',
    zoom: 'appearance.zoom',
  },
  language: {
    locale: 'language.locale',
  },
  settings: {
    section: 'settings.section',
  },
  startup: {
    restoreRoute: 'startup.restoreRoute',
    lastRoute: 'startup.lastRoute',
  },
  chat: {
    defaultModel: 'chat.defaultModel',
    efforts: 'chat.efforts',
    sendMode: 'chat.sendMode',
  },
  tools: {
    // Only the overrides are stored: a tool whose id is absent keeps its own default
    toggles: 'tools.toggles',
    // Off by default: every enabled tool is declared, exactly as before lazy loading existed
    lazy: 'tools.lazy',
    // How far one run may go before it pauses and asks whether to keep calling tools
    maxRounds: 'tools.maxRounds',
    maxCalls: 'tools.maxCalls',
    // How many times that question may be answered with "keep going"; 0 never asks
    maxExtensions: 'tools.maxExtensions',
  },
  instructions: {
    // Instruction files the user added, each with its own switch; the workspace roots' own file is
    // discovered rather than listed, so it never appears here.
    files: 'instructions.files',
  },
} as const
