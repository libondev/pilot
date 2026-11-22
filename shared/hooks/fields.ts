import type { HookHandler } from './types.js'

type HandlerShape = {
  type: string
  command?: string
  url?: string
  server?: string
  tool?: string
  prompt?: string
}

export type HookHandlerType = HookHandler['type']

export const hookHandlerTypes: readonly HookHandlerType[] = [
  'command',
  'http',
  'mcp_tool',
  'prompt',
  'agent',
]

export const isHookHandlerComplete = (handler: HandlerShape): boolean => {
  switch (handler.type) {
    case 'command':
      return Boolean(handler.command?.trim())
    case 'http':
      return Boolean(handler.url?.trim())
    case 'mcp_tool':
      return Boolean(handler.server?.trim() && handler.tool?.trim())
    case 'prompt':
    case 'agent':
      return Boolean(handler.prompt?.trim())
    default:
      return false
  }
}
