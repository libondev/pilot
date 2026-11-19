import type { HookHandler, HookMatcherGroup } from './types.js'

type HandlerShape = {
  type: string
  command?: string
  url?: string
  server?: string
  tool?: string
  prompt?: string
}

export type HookFieldKind =
  | 'string'
  | 'array'
  | 'stringArray'
  | 'stringMap'
  | 'number'
  | 'boolean'
  | 'object'
  | 'enum'

export type HookFieldSpec = {
  key: string
  kind: HookFieldKind
  required?: boolean
  values?: readonly string[]
  /** Renderer i18n key; shared code never imports vue-i18n. */
  i18n: string
}

const field = (
  key: string,
  kind: HookFieldKind,
  i18n: string,
  extra: Partial<Pick<HookFieldSpec, 'required' | 'values'>> = {},
): HookFieldSpec => ({ key, kind, i18n, ...extra })

const fieldKey = (name: string) => `settings.hooks.guide.fields.${name}`

export const hookRootFields: readonly HookFieldSpec[] = [
  field('version', 'number', fieldKey('root.version')),
  field('hooks', 'object', fieldKey('root.hooks')),
]

export const hookGroupFields: readonly HookFieldSpec[] = [
  field('matcher', 'string', fieldKey('group.matcher')),
  field('hooks', 'array', fieldKey('group.hooks'), { required: true }),
]

export const hookCommonFields: readonly HookFieldSpec[] = [
  field('type', 'enum', fieldKey('common.type'), { required: true }),
  field('if', 'string', fieldKey('common.if')),
  field('timeout', 'number', fieldKey('common.timeout')),
  field('statusMessage', 'string', fieldKey('common.statusMessage')),
  field('once', 'boolean', fieldKey('common.once')),
  field('onFailure', 'enum', fieldKey('common.onFailure'), {
    values: ['continue', 'block'],
  }),
  field('async', 'boolean', fieldKey('common.async')),
  field('asyncRewake', 'boolean', fieldKey('common.asyncRewake')),
]

export const hookHandlerFields = {
  command: [
    field('command', 'string', fieldKey('command.command'), { required: true }),
    field('args', 'stringArray', fieldKey('command.args')),
    field('shell', 'enum', fieldKey('command.shell'), {
      values: ['bash', 'powershell', 'cmd'],
    }),
  ],
  http: [
    field('url', 'string', fieldKey('http.url'), { required: true }),
    field('headers', 'stringMap', fieldKey('http.headers')),
    field('allowedEnvVars', 'stringArray', fieldKey('http.allowedEnvVars')),
  ],
  mcp_tool: [
    field('server', 'string', fieldKey('mcp_tool.server'), { required: true }),
    field('tool', 'string', fieldKey('mcp_tool.tool'), { required: true }),
    field('input', 'object', fieldKey('mcp_tool.input')),
  ],
  prompt: [
    field('prompt', 'string', fieldKey('model.prompt'), { required: true }),
    field('model', 'string', fieldKey('model.model')),
  ],
  agent: [
    field('prompt', 'string', fieldKey('model.prompt'), { required: true }),
    field('model', 'string', fieldKey('model.model')),
  ],
} as const satisfies Record<HookHandler['type'], readonly HookFieldSpec[]>

export type HookHandlerType = keyof typeof hookHandlerFields

export const hookHandlerTypes = Object.keys(hookHandlerFields) as HookHandlerType[]

/** All fields shown for one handler type, with common fields first. */
export const hookFieldsFor = (type: HookHandlerType): readonly HookFieldSpec[] => [
  ...hookCommonFields,
  ...hookHandlerFields[type],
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

export const isHookGroupComplete = (group: HookMatcherGroup): boolean =>
  group.hooks.length > 0 && group.hooks.every(isHookHandlerComplete)
