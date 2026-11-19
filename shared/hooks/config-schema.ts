import type {
  CommonHookHandler,
  HookConfig,
  HookEvent,
  HookHandler,
  HookMatcherGroup,
  HookSource,
} from './types.js'
import { AppError } from '../core/app-error.js'
import { describeValue, isRecord } from '../core/guards.js'
import { isHookEvent } from './types.js'

export type ParsedHooks = {
  config: HookConfig
  warnings: string[]
}

export const emptyHooksConfig = (): HookConfig => ({ version: 1, hooks: {} })

const stringField = (value: unknown): string | undefined =>
  typeof value === 'string' && value.length > 0 ? value : undefined

const stringArray = (value: unknown): string[] | undefined =>
  Array.isArray(value) && value.every((entry) => typeof entry === 'string')
    ? (value as string[])
    : undefined

const stringMap = (value: unknown): Record<string, string> | undefined => {
  if (!isRecord(value) || !Object.values(value).every((entry) => typeof entry === 'string')) {
    return undefined
  }

  return value as Record<string, string>
}

const recordMap = (value: unknown): Record<string, unknown> | undefined =>
  isRecord(value) ? value : undefined

const parseHandler = (value: unknown): HookHandler | null => {
  if (!isRecord(value)) {
    return null
  }

  switch (value.type) {
    case 'command': {
      const command = stringField(value.command)

      if (!command) {
        return null
      }

      return {
        type: 'command',
        command,
        ...(stringArray(value.args) ? { args: stringArray(value.args) } : {}),
        ...(value.shell === 'bash' || value.shell === 'powershell' || value.shell === 'cmd'
          ? { shell: value.shell }
          : {}),
        ...(value.async === true ? { async: true } : {}),
        ...(value.asyncRewake === true ? { asyncRewake: true } : {}),
      }
    }
    case 'http': {
      const url = stringField(value.url)

      if (!url) {
        return null
      }

      return {
        type: 'http',
        url,
        ...(stringMap(value.headers) ? { headers: stringMap(value.headers) } : {}),
        ...(stringArray(value.allowedEnvVars)
          ? { allowedEnvVars: stringArray(value.allowedEnvVars) }
          : {}),
      }
    }
    case 'mcp_tool': {
      const server = stringField(value.server)
      const tool = stringField(value.tool)

      if (!server || !tool) {
        return null
      }

      return {
        type: 'mcp_tool',
        server,
        tool,
        ...(recordMap(value.input) ? { input: recordMap(value.input) } : {}),
      }
    }
    case 'prompt':
    case 'agent': {
      const prompt = stringField(value.prompt)

      if (!prompt) {
        return null
      }

      return {
        type: value.type,
        prompt,
        ...(stringField(value.model) ? { model: stringField(value.model) } : {}),
      }
    }
    default:
      return null
  }
}

const parseCommonHandler = (value: unknown): CommonHookHandler | null => {
  const handler = parseHandler(value)

  if (!handler || !isRecord(value)) {
    return null
  }

  const timeout =
    typeof value.timeout === 'number' && Number.isFinite(value.timeout) ? value.timeout : undefined

  return {
    ...handler,
    ...(typeof value.if === 'string' ? { if: value.if } : {}),
    ...(timeout !== undefined && timeout >= 0 ? { timeout } : {}),
    ...(stringField(value.statusMessage)
      ? { statusMessage: stringField(value.statusMessage) }
      : {}),
    ...(value.once === true ? { once: true } : {}),
    ...(value.onFailure === 'block' || value.onFailure === 'continue'
      ? { onFailure: value.onFailure }
      : {}),
  }
}

const parseGroups = (
  value: unknown,
  event: HookEvent,
  source: HookSource,
  warnings: string[],
): HookMatcherGroup[] => {
  if (value === undefined) {
    return []
  }

  if (!Array.isArray(value)) {
    warnings.push(`${event}: matcher groups must be an array`)
    return []
  }

  const groups: HookMatcherGroup[] = []

  for (const [groupIndex, groupValue] of value.entries()) {
    if (!isRecord(groupValue)) {
      warnings.push(`${event}[${groupIndex}]: group is not an object`)
      continue
    }

    const handlerValues = groupValue.hooks

    if (!Array.isArray(handlerValues)) {
      warnings.push(`${event}[${groupIndex}]: hooks must be an array`)
      continue
    }

    const handlers: CommonHookHandler[] = []

    for (const [handlerIndex, handlerValue] of handlerValues.entries()) {
      const handler = parseCommonHandler(handlerValue)

      if (handler) {
        handlers.push(handler)
      } else {
        warnings.push(`${event}[${groupIndex}][${handlerIndex}]: unsupported handler`)
      }
    }

    if (handlers.length === 0) {
      continue
    }

    groups.push({
      id:
        typeof groupValue.id === 'string' && groupValue.id.trim()
          ? groupValue.id
          : `${source}:${event}:${groupIndex}`,
      source,
      hooks: handlers,
      ...(typeof groupValue.matcher === 'string' ? { matcher: groupValue.matcher } : {}),
    })
  }

  return groups
}

/** A bad entry is dropped with a warning; a bad file shape is an error the UI can explain. */
export const parseHooksFile = (value: unknown, source: HookSource = 'user'): ParsedHooks => {
  if (value === undefined) {
    return { config: emptyHooksConfig(), warnings: [] }
  }

  if (!isRecord(value)) {
    throw new AppError('hooks.file.notObject', { source })
  }

  if (value.version !== undefined && value.version !== 1) {
    throw new AppError('hooks.file.version', { version: describeValue(value.version) })
  }

  const hooks: HookConfig['hooks'] = {}
  const warnings: string[] = []

  if (value.hooks !== undefined) {
    if (!isRecord(value.hooks)) {
      throw new AppError('hooks.file.hooksInvalid')
    }

    for (const [event, groups] of Object.entries(value.hooks)) {
      if (!isHookEvent(event)) {
        warnings.push(`unknown event ${event}`)
        continue
      }

      const parsed = parseGroups(groups, event, source, warnings)

      if (parsed.length) {
        hooks[event] = parsed
      }
    }
  }

  return { config: { version: 1, hooks }, warnings }
}

/**
 * The file keeps the reference shape: `id` and `source` are Pilot's own bookkeeping (the GUI uses the
 * id as a key, the loader derives `source` from the path), so they are stripped on the way out.
 */
const withoutBookkeeping = (config: HookConfig): HookConfig => {
  const hooks: HookConfig['hooks'] = {}

  for (const [event, groups] of Object.entries(config.hooks) as [HookEvent, HookMatcherGroup[]][]) {
    // The cast is the wire format's: a written group is exactly what `parseGroups` needs to read
    hooks[event] = (groups ?? []).map((group) => ({
      hooks: group.hooks,
      ...(group.matcher !== undefined ? { matcher: group.matcher } : {}),
    })) as HookMatcherGroup[]
  }

  return { version: config.version, hooks }
}

/** The user file is the only one the GUI writes; project and local files are read-only mirrors. */
export const parseHooksDraft = (value: unknown): HookConfig => {
  if (!isRecord(value)) {
    throw new AppError('hooks.draft.notObject')
  }

  if (value.source !== undefined && value.source !== 'user') {
    throw new AppError('hooks.draft.sourceReadOnly', { source: describeValue(value.source) })
  }

  return withoutBookkeeping(parseHooksFile(value.config ?? value, 'user').config)
}
