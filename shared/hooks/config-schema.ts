import type {
  CommonHookHandler,
  HookConfig,
  HookEvent,
  HookMatcherGroup,
  HookSource,
} from './types.js'
import { z } from 'zod'
import { AppError } from '../core/app-error.js'
import { describeValue, omitUndefined } from '../core/guards.js'
import { isHookEvent } from './types.js'

export type ParsedHooks = {
  config: HookConfig
  warnings: string[]
}

export const emptyHooksConfig = (): HookConfig => ({ version: 1, hooks: {} })

/**
 * A condition decides when the hook runs: dropped, it would fire on the events the user excluded.
 */
const conditionFields = { if: z.string().optional() }

/**
 * A field that decides what runs. When one of these cannot be read the handler is rejected: running
 * without the arguments or headers the user wrote is doing the wrong thing quietly, which is worse
 * than not running at all.
 */
const runSchema = z.discriminatedUnion('type', [
  z.object({
    ...conditionFields,
    type: z.literal('command'),
    command: z.string().min(1),
    // Optional, but one that is written has to be readable: a command run with half its arguments
    // is the failure this schema exists to prevent
    args: z.array(z.string()).optional(),
  }),
  z.object({
    ...conditionFields,
    type: z.literal('http'),
    url: z.string().min(1),
    headers: z.record(z.string(), z.string()).optional(),
    allowedEnvVars: z.array(z.string()).optional(),
  }),
  z.object({
    ...conditionFields,
    type: z.literal('mcp_tool'),
    server: z.string().min(1),
    tool: z.string().min(1),
    input: z.record(z.string(), z.unknown()).optional(),
  }),
  z.object({
    ...conditionFields,
    type: z.enum(['prompt', 'agent']),
    prompt: z.string().min(1),
  }),
])

/**
 * A field that only modifies the run. One that cannot be read is reported and left out: a hook that
 * still knows what to run is worth more than the timeout beside it.
 */
const modifierSchemas = {
  shell: z.enum(['bash', 'powershell', 'cmd']),
  async: z.literal(true),
  asyncRewake: z.literal(true),
  model: z.string().min(1),
  // Seconds; a negative or unreadable one would leave the hook unbounded
  timeout: z.number().nonnegative(),
  statusMessage: z.string().min(1),
  once: z.literal(true),
  onFailure: z.enum(['block', 'continue']),
}

type Modifier = keyof typeof modifierSchemas

const isRecordValue = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const readHandler = (
  value: unknown,
  where: (field: string) => string,
  warnings: string[],
): CommonHookHandler | null => {
  const run = runSchema.safeParse(value)

  if (!run.success) {
    return null
  }

  const raw = value as Record<string, unknown>
  const modifiers: Partial<Record<Modifier, unknown>> = {}

  for (const [field, schema] of Object.entries(modifierSchemas) as [Modifier, z.ZodType][]) {
    if (raw[field] === undefined) {
      continue
    }

    const parsed = schema.safeParse(raw[field])

    if (parsed.success) {
      modifiers[field] = parsed.data
    } else {
      warnings.push(`${where(field)}: unreadable value ignored`)
    }
  }

  return { ...omitUndefined(run.data), ...omitUndefined(modifiers) } as CommonHookHandler
}

const groupSchema = z.object({
  id: z.string().optional(),
  matcher: z.string().optional(),
  hooks: z.array(z.unknown()),
})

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
    const group = groupSchema.safeParse(groupValue)

    if (!group.success) {
      warnings.push(
        isRecordValue(groupValue)
          ? `${event}[${groupIndex}]: hooks must be an array`
          : `${event}[${groupIndex}]: group is not an object`,
      )
      continue
    }

    const handlers = group.data.hooks.flatMap((entry, handlerIndex) => {
      const where = (field: string) =>
        `${event}[${groupIndex}][${handlerIndex}].${field}`
      const handler = readHandler(entry, where, warnings)

      if (!handler) {
        warnings.push(`${event}[${groupIndex}][${handlerIndex}]: unsupported handler`)

        return []
      }

      return [handler]
    })

    if (handlers.length === 0) {
      continue
    }

    const id = group.data.id?.trim() ? group.data.id : `${source}:${event}:${groupIndex}`

    groups.push({
      id,
      source,
      hooks: handlers,
      ...(group.data.matcher === undefined ? {} : { matcher: group.data.matcher }),
    })
  }

  return groups
}

const hooksFileSchema = z.looseObject({
  version: z.literal(1).optional(),
  hooks: z.record(z.string(), z.unknown()).optional(),
})

/** A bad entry is dropped with a warning; a bad file shape is an error the UI can explain. */
export const parseHooksFile = (value: unknown, source: HookSource = 'user'): ParsedHooks => {
  if (value === undefined) {
    return { config: emptyHooksConfig(), warnings: [] }
  }

  const file = hooksFileSchema.safeParse(value)

  if (!file.success) {
    if (!isRecordValue(value)) {
      throw new AppError('hooks.config.notObject', { source })
    }

    const version = value.version

    if (version !== undefined && version !== 1) {
      throw new AppError('hooks.config.version', { version: describeValue(version) })
    }

    throw new AppError('hooks.config.hooksInvalid')
  }

  const hooks: HookConfig['hooks'] = {}
  const warnings: string[] = []

  for (const [event, groups] of Object.entries(file.data.hooks ?? {})) {
    if (!isHookEvent(event)) {
      warnings.push(`unknown event ${event}`)
      continue
    }

    const parsed = parseGroups(groups, event, source, warnings)

    if (parsed.length) {
      hooks[event] = parsed
    }
  }

  return { config: { version: 1, hooks }, warnings }
}

/**
 * The file keeps the reference shape: `id` and `source` are Pilot's bookkeeping and are stripped on
 * the way out.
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

export const parseHooksDraft = (value: unknown): HookConfig => {
  if (!isRecordValue(value)) {
    throw new AppError('hooks.draft.notObject')
  }

  return withoutBookkeeping(parseHooksFile(value, 'user').config)
}
