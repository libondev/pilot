// The settings file stays flat: every key is "module.name" and nothing is nested.
export const settingsKeys = {
  appearance: {
    reduceMotion: 'appearance.reduceMotion',
    uiFont: 'appearance.uiFont',
    codeFont: 'appearance.codeFont',
    sidebarWidth: 'appearance.sidebarWidth',
    sidebarCollapsed: 'appearance.sidebarCollapsed',
    rightPanelWidth: 'appearance.rightPanelWidth',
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
    // A conversation without a folder of its own writes generated files here; empty is downloads
    defaultDir: 'workspace.defaultDir',
    // Last WSL distribution and folder opened, so the dialog starts where the user left off
    wslDistro: 'workspace.wslDistro',
    wslPath: 'workspace.wslPath',
  },
  startup: {
    restoreRoute: 'startup.restoreRoute',
    lastRoute: 'startup.lastRoute',
  },
  window: {
    // On: the close button hides the window into the tray, so a reply in flight keeps running
    keepInTray: 'window.keepInTray',
    // On: holds an OS app-suspension blocker while any run or compaction is active
    preventSleepWhileRunning: 'window.preventSleepWhileRunning',
  },
  chat: {
    defaultModel: 'chat.defaultModel',
    efforts: 'chat.efforts',
    // The agent the last new chat was started in; empty is the built-in behaviour
    agent: 'chat.agent',
    // The squad the last new chat was started in; empty is a normal chat
    squad: 'chat.squad',
    // Warn before a model switch rebuilds the cache on a conversation with history
    modelSwitchWarning: 'chat.modelSwitchWarning',
    // The empty conversation each workspace is on its way to, so its URL survives a reload
    drafts: 'chat.drafts',
    // The workspaces the user pinned, in the order they were pinned in
    pinnedWorkspaces: 'chat.pinnedWorkspaces',
    // Global compaction thresholds, background lead, and per-model overrides
    compaction: 'chat.compaction',
    // What happens to queued prompts when a run fails: keep, continue, or withdraw
    afterFailedRun: 'chat.afterFailedRun',
    // Whether a boundary absorbs one queued steer or all of them
    steeringMode: 'chat.steeringMode',
    // Whether draining after a run starts one queued follow-up or merges all of them
    followUpMode: 'chat.followUpMode',
  },
  tools: {
    // Only the overrides are stored: a tool whose id is absent keeps its own default
    toggles: 'tools.toggles',
    // False turns the budget off: a run never pauses on rounds or calls
    limitsEnabled: 'tools.limitsEnabled',
    maxRounds: 'tools.maxRounds',
    maxCalls: 'tools.maxCalls',
    // How many times that question may be answered with "keep going"; 0 never asks
    maxExtensions: 'tools.maxExtensions',
    // How many concurrency-safe tool calls of one reply run at the same time
    maxConcurrency: 'tools.maxConcurrency',
    // "partial" guards the writing tools, "allow" lets everything through, "ask" guards every call
    approvalMode: 'tools.approvalMode',
    approvals: 'tools.approvals',
    // Chips under a finished reply; each reply costs one short extra request when on
    followUpSuggestions: 'tools.followUpSuggestions',
    // The model that writes reply suggestions; empty follows the conversation's own model
    suggestionModel: 'tools.suggestionModel',
    // The first message gets a model-written title; a title the user renamed is kept
    autoTitles: 'tools.autoTitles',
    // The model that writes titles; empty follows the conversation's own model
    titleModel: 'tools.titleModel',
    // The model the advisor tool consults, same encoding; empty consults the chat's own model
    advisorModel: 'tools.advisorModel',
    // The thinking level the advisor requests; empty follows the chat's effort or the model's default
    advisorEffort: 'tools.advisorEffort',
    // The model generate_image draws with; empty draws with the first image model on offer
    imageModel: 'tools.imageModel',
    // The model of the decision tool; empty uses the first decision model on offer
    decisionModel: 'tools.decisionModel',
    webSearchProvider: 'tools.webSearchProvider',
    webFetchProvider: 'tools.webFetchProvider',
  },
  prompt: {
    // The user's standing block, on top of Pilot's built-in prompt rather than instead of it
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
  agents: {
    toggles: 'agents.toggles',
    // Model and effort overrides for built-in agents, keyed by agent id
    overrides: 'agents.overrides',
  },
  squads: {
    toggles: 'squads.toggles',
    // Model and effort overrides for built-in squads, keyed by squad id
    overrides: 'squads.overrides',
  },
  actions: {
    toggles: 'actions.toggles',
  },
  hooks: {
    // A master switch that leaves every configured handler in place
    enabled: 'hooks.enabled',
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
