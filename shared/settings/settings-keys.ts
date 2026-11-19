// The settings file stays flat: every key is "module.name" and nothing is nested.
export const settingsKeys = {
  appearance: {
    reduceMotion: 'appearance.reduceMotion',
    uiFont: 'appearance.uiFont',
    codeFont: 'appearance.codeFont',
    sidebarWidth: 'appearance.sidebarWidth',
    sidebarCollapsed: 'appearance.sidebarCollapsed',
    rightPanelWidth: 'appearance.rightPanelWidth',
    rightPanelCollapsed: 'appearance.rightPanelCollapsed',
    wrapPreview: 'appearance.wrapPreview',
    zoom: 'appearance.zoom',
  },
  language: {
    locale: 'language.locale',
  },
  settings: {
    section: 'settings.section',
  },
  workspace: {
    // Where a conversation without a folder of its own writes generated files; empty is downloads
    defaultDir: 'workspace.defaultDir',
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
    // Warn before a model switch rebuilds the cache on a conversation with history
    modelSwitchWarning: 'chat.modelSwitchWarning',
    // Chips under a finished reply; each reply costs one short extra request when on
    followUpSuggestions: 'chat.followUpSuggestions',
    suggestionModel: 'chat.suggestionModel',
    // The empty conversation each workspace is on its way to, so its URL survives a reload
    drafts: 'chat.drafts',
  },
  tools: {
    // Only the overrides are stored: a tool whose id is absent keeps its own default
    toggles: 'tools.toggles',
    // On by default: only core tools are declared, the rest load through tool_search
    lazy: 'tools.lazy',
    // Set once the offer has been made, so the question is never asked a second time
    lazySuggested: 'tools.lazySuggested',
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
    // The model the explore sub-agent runs on, encoded "provider/model"; empty is "inherit"
    subagentModel: 'tools.subagentModel',
    // The model the advisor tool consults, same encoding; empty consults the chat's own model
    advisorModel: 'tools.advisorModel',
    // How many of the newest turns the advisor reads; 0 sends the whole conversation
    advisorTurns: 'tools.advisorTurns',
    // Which service web_search queries; "exa" is the keyless default
    webSearchProvider: 'tools.webSearchProvider',
    // Which service web_fetch reads pages with; "local" is the built-in fetcher
    webFetchProvider: 'tools.webFetchProvider',
  },
  prompt: {
    // The user's own standing block: behavior and tone for every conversation, on top of Pilot's
    // built-in prompt rather than instead of it
    custom: 'prompt.custom',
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
  hooks: {
    // A temporary master switch that leaves every configured handler in place
    disableAll: 'hooks.disableAllHooks',
    // Workspace roots allowed to contribute .agents/hooks*.json
    trustedWorkspaces: 'hooks.trustedWorkspaces',
    // "provider/model" for prompt and agent hooks; empty means the chat model
    backgroundModel: 'hooks.backgroundModel',
    // HTTP hooks only run against these URLs when the list is non-empty
    allowedHttpHookUrls: 'hooks.allowedHttpHookUrls',
    // Environment variables HTTP hook headers may interpolate
    httpHookAllowedEnvVars: 'hooks.httpHookAllowedEnvVars',
  },
} as const
