/**
 * The one place an IPC channel name is written. The preload calls these names and the main process
 * registers handlers under them, so a name that exists on one side only — a typo, a rename applied
 * to one file — fails the typecheck here instead of failing silently at runtime, where an invoke
 * with no handler just never settles.
 */
export const ipcChannels = {
  window: {
    setChromeColors: 'window:set-chrome-colors',
    setTrayText: 'window:set-tray-text',
  },
  cli: {
    status: 'cli:status',
    install: 'cli:install',
    uninstall: 'cli:uninstall',
  },
  settings: {
    get: 'settings:get',
    update: 'settings:update',
    changed: 'settings:changed',
  },
  log: {
    error: 'log:error',
    openFolder: 'log:openFolder',
  },
  tools: {
    list: 'tools:list',
  },
  mcp: {
    get: 'mcp:get',
    save: 'mcp:save',
    delete: 'mcp:delete',
    restart: 'mcp:restart',
    authorize: 'mcp:authorize',
    changed: 'mcp:changed',
  },
  instructions: {
    pick: 'instructions:pick',
    inspect: 'instructions:inspect',
    discovered: 'instructions:discovered',
    reveal: 'instructions:reveal',
  },
  skills: {
    pick: 'skills:pick',
    inspect: 'skills:inspect',
    list: 'skills:list',
    discoverable: 'skills:discoverable',
    reveal: 'skills:reveal',
  },
  commands: {
    list: 'commands:list',
    pick: 'commands:pick',
    inspect: 'commands:inspect',
    reveal: 'commands:reveal',
  },
  files: {
    search: 'files:search',
    used: 'files:used',
  },
  credentials: {
    status: 'credentials:status',
  },
  models: {
    get: 'models:get',
    save: 'models:save',
    setDisabled: 'models:setDisabled',
    test: 'models:test',
    delete: 'models:delete',
    changed: 'models:changed',
  },
  chat: {
    list: 'chat:list',
    containers: 'chat:containers',
    addContainer: 'chat:addContainer',
    addContainerPath: 'chat:addContainerPath',
    removeContainer: 'chat:removeContainer',
    renameContainer: 'chat:renameContainer',
    catalog: 'chat:catalog',
    get: 'chat:get',
    markRead: 'chat:markRead',
    setActive: 'chat:setActive',
    draft: 'chat:draft',
    saveDraftText: 'chat:saveDraftText',
    start: 'chat:start',
    send: 'chat:send',
    regenerate: 'chat:regenerate',
    editResend: 'chat:editResend',
    rollback: 'chat:rollback',
    rollbackPreview: 'chat:rollbackPreview',
    abort: 'chat:abort',
    compact: 'chat:compact',
    answerQuestion: 'chat:answerQuestion',
    answerLimit: 'chat:answerLimit',
    answerApproval: 'chat:answerApproval',
    setModel: 'chat:setModel',
    setEffort: 'chat:setEffort',
    setMode: 'chat:setMode',
    modes: 'chat:modes',
    revealMode: 'chat:revealMode',
    openModesFolder: 'chat:openModesFolder',
    refreshContext: 'chat:refreshContext',
    renameSession: 'chat:renameSession',
    archive: 'chat:archive',
    duplicate: 'chat:duplicate',
    unarchive: 'chat:unarchive',
    deleteChat: 'chat:delete',
    event: 'chat:event',
  },
} as const
