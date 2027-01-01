import type { ToolGroup, ToolMode } from '../../../shared/tools/tool-catalog.js'
import type { ToolCaller, ToolHost, ToolModule, ToolResultControl, ToolSubjectFn } from './types.js'
import type { AgentToolResult } from '@earendil-works/pi-agent-core'
import type { Tool } from '@earendil-works/pi-ai'
import type { ZodError } from 'zod'
import * as z from 'zod'

/**
 * "path: message; path: message", one line for a log or a tool error. `fallback` names the value when
 * the failure was the value itself rather than one of its fields.
 */
const issuesText = (error: ZodError, fallback = 'arguments'): string =>
  error.issues
    .map((issue: z.core.$ZodIssue) => `${issue.path.join('.') || fallback}: ${issue.message}`)
    .join('; ')

/**
 * The one place zod and pi meet. A tool declares a zod schema and an `execute` that receives the
 * parsed value; this file turns that into the tool object pi wants.
 *
 * `parameters` must be JSON Schema, because pi serialises it into the provider request: `z.toJSONSchema`
 * produces it, and pi types that field as `TSchema`, so the cast lives here once instead of in every
 * tool. pi does not validate our calls — our run loop executes whatever the model sent — so the parse
 * below is what turns "the model sent garbage" into a readable error result.
 */

type ToolParameters = Tool['parameters']

/** Converting is not free and a schema never changes, so each one is converted once. */
const parametersCache = new WeakMap<z.ZodType, ToolParameters>()

const parametersOf = (schema: z.ZodType): ToolParameters => {
  const cached = parametersCache.get(schema)

  if (cached) {
    return cached
  }

  // `input`, not the default `output`: these parameters describe what the model sends, so a field
  // with a default stays optional instead of being listed as required. Input mode omits
  // `additionalProperties: false`; a tool that wants it declares `z.strictObject`.
  const converted = z.toJSONSchema(schema, { io: 'input' }) as Record<string, unknown>

  // Providers disagree about $schema, and it carries nothing a tool call needs
  delete converted.$schema
  parametersCache.set(schema, converted as ToolParameters)

  return converted as ToolParameters
}

const invalidArguments = (name: string, error: z.ZodError) =>
  new Error(`Invalid arguments for tool "${name}": ${issuesText(error)}`)

/** The text result every tool returns; `isError` is what tells the model the call failed. */
export const textResult = (
  text: string,
  isError = false,
  control?: ToolResultControl,
): AgentToolResult<unknown> & { control?: ToolResultControl } => ({
  content: [{ type: 'text', text }],
  details: {},
  ...(isError ? { isError: true } : {}),
  ...(control ? { control } : {}),
})

type ToolDefinition<TSchema extends z.ZodType> = {
  name: string
  label: string
  /** Model-facing summary of what the tool does and when to use it. */
  description: string
  group: ToolGroup
  schema: TSchema
  guideline?: ToolModule['guideline']
  /** Absent keeps the on-demand default; see `ToolModule.defaultMode`. */
  defaultMode?: ToolMode
  locked?: boolean
  /** Loaded alongside this tool; see `ToolModule`. */
  loadsWith?: readonly string[]
  /** See `ToolModule.replay`. */
  replay?: 'safe' | 'unsafe'
  /** See `ToolModule.concurrencySafe`. */
  concurrencySafe?: boolean
  /** See `ToolModule.subject`. */
  subject?: ToolSubjectFn
  /** See `ToolModule.callers`. */
  callers?: readonly ToolCaller[]
  /** Receives the arguments already parsed against `schema`. */
  execute: (
    params: z.infer<TSchema>,
    host: ToolHost,
    options: { signal?: AbortSignal; toolCallId: string },
  ) => Promise<AgentToolResult<unknown>>
}

export const defineTool = <TSchema extends z.ZodType>(
  definition: ToolDefinition<TSchema>,
): ToolModule => ({
  name: definition.name,
  group: definition.group,
  defaultMode: definition.defaultMode,
  locked: definition.locked,
  loadsWith: definition.loadsWith,
  guideline: definition.guideline,
  ...(definition.replay ? { replay: definition.replay } : {}),
  ...(definition.concurrencySafe === true ? { concurrencySafe: true } : {}),
  ...(definition.subject ? { subject: definition.subject } : {}),
  ...(definition.callers ? { callers: definition.callers } : {}),
  create: (host) => ({
    name: definition.name,
    label: definition.label,
    description: definition.description,
    parameters: parametersOf(definition.schema),
    ...(definition.concurrencySafe === true ? { concurrencySafe: true } : {}),
    ...(definition.subject ? { subject: definition.subject } : {}),
    ...(definition.callers ? { callers: definition.callers } : {}),
    execute: async (toolCallId, params, signal) => {
      const parsed = definition.schema.safeParse(params)

      if (!parsed.success) {
        throw invalidArguments(definition.name, parsed.error)
      }

      return definition.execute(parsed.data, host, { signal, toolCallId })
    },
  }),
})
