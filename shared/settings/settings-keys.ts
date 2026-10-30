// The settings file stays flat: every key is "module.name" and nothing is nested.
export const settingsKeys = {
  appearance: {
    reduceMotion: 'appearance.reduceMotion',
    uiFont: 'appearance.uiFont',
    codeFont: 'appearance.codeFont',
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
  window: {
    // On: the close button hides the window into the tray, so a reply in flight keeps running
    keepInTray: 'window.keepInTray',
  },
  chat: {
    defaultModel: 'chat.defaultModel',
    efforts: 'chat.efforts',
    sendMode: 'chat.sendMode',
    // The empty conversation each workspace is on its way to, so its URL survives a reload
    drafts: 'chat.drafts',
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
    // When a tool call asks before it runs: "partial" guards the writing ones, "allow" lets
    // everything through, "ask" guards every call
    approvalMode: 'tools.approvalMode',
    // The "always" answers, one rule per tool and scope
    approvals: 'tools.approvals',
  },
  instructions: {
    files: 'instructions.files',
  },
  skills: {
    files: 'skills.files',
  },
  commands: {
    files: 'commands.files',
    toggles: 'commands.toggles',
  },
} as const
