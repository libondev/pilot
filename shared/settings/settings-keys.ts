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
  startup: {
    restoreRoute: 'startup.restoreRoute',
    lastRoute: 'startup.lastRoute',
  },
  chat: {
    defaultModel: 'chat.defaultModel',
    efforts: 'chat.efforts',
  },
} as const
